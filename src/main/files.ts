import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { core, flow } from './core';
import { Writable, type Readable } from 'node:stream';
import type { SFTPWrapper, Stats } from 'ssh2';
import type { DirectoryListing, FileEntry, FileLocation, FileMutation, TextDocument } from '../shared/types';


/** Treat server filenames as single components, even on a different host platform. */
export function safeChildPath(parent: string, name: string): string {
  core('child', name);
  return path.posix.join(parent, name);
}

export function isMissing(error: unknown): boolean {
  const code = (error as { code?: string | number })?.code;
  return code === 'ENOENT' || code === 2;
}

function entry(name: string, filePath: string, stat: { mode: number; size: number; mtimeMs?: number; mtime?: number | Date }): FileEntry {
  const typeBits = stat.mode & 0o170000;
  if (![0o040000, 0o100000, 0o120000].includes(typeBits)) throw Object.assign(new Error(`Unsupported special file: ${filePath}`), { code: 'UNSUPPORTED_FILE' });
  return {
    name, path: filePath, size: stat.size, mode: stat.mode,
    type: typeBits === 0o040000 ? 'directory' : typeBits === 0o120000 ? 'symlink' : 'file',
    mtime: stat.mtimeMs ?? (typeof stat.mtime === 'number' ? stat.mtime * 1000 : Number(stat.mtime)),
  };
}

export class FileService {
  constructor(private readonly getSFTP: (id: string) => Promise<SFTPWrapper>, private readonly serverIdentity: (id: string) => string = id => id) {}

  endpointKey(location: FileLocation): string {
    return location.side === 'local' ? 'local' : `remote:${this.serverIdentity(location.connectionId!)}`;
  }

  normalize(location: FileLocation): FileLocation {
    core('location', location);
    return { ...location, path: location.side === 'local' ? path.resolve(location.path) : path.posix.normalize(location.path) };
  }

  private async remote(location: FileLocation): Promise<SFTPWrapper> { return this.getSFTP(location.connectionId!); }

  /** All metadata uses lstat: callers must consciously handle links rather than follow them. */
  async stat(input: FileLocation): Promise<FileEntry> {
    const location = this.normalize(input);
    const stats = location.side === 'local' ? await fsp.lstat(location.path) : await new Promise<Stats>(async (resolve, reject) => {
      try { (await this.remote(location)).lstat(location.path, (error, value) => error ? reject(error) : resolve(value)); } catch (error) { reject(error); }
    });
    return entry(path.posix.basename(location.path), location.path, stats);
  }

  async exists(location: FileLocation): Promise<FileEntry | undefined> {
    try { return await this.stat(location); } catch (error) { if (isMissing(error)) return undefined; throw error; }
  }

  /** Detect filesystem aliases before opening a destination with truncation. */
  async sameFile(first: FileLocation, second: FileLocation): Promise<boolean> {
    const a = this.normalize(first), b = this.normalize(second);
    if (this.endpointKey(a) !== this.endpointKey(b)) return false;
    try {
      if (a.side === 'local') {
        const [left, right] = await Promise.all([fsp.stat(a.path), fsp.stat(b.path)]);
        return left.dev === right.dev && left.ino === right.ino;
      }
      const canonical = async (location: FileLocation) => {
        const sftp = await this.remote(location);
        return new Promise<string>((resolve, reject) => sftp.realpath(location.path, (error, result) => error ? reject(error) : resolve(result)));
      };
      const [left, right] = await Promise.all([canonical(a), canonical(b)]);
      return left === right;
    } catch (error) { if (isMissing(error)) return false; throw error; }
  }

  async list(input: FileLocation): Promise<DirectoryListing> {
    let location = this.normalize(input);
    if (location.side === 'remote') {
      const sftp = await this.remote(location);
      const resolved = await new Promise<string>((resolve, reject) => sftp.realpath(location.path === '~' ? '.' : location.path, (error, result) => error ? reject(error) : resolve(result)));
      location = { ...location, path: resolved };
    }
    if ((await this.stat(location)).type !== 'directory') throw new Error('Not a directory');
    let entries: FileEntry[];
    if (location.side === 'local') {
      const supported = await Promise.all((await fsp.readdir(location.path)).map(async name => {
        try { return await this.stat({ ...location, path: safeChildPath(location.path, name) }); }
        catch (error) { if ((error as { code?: string }).code === 'UNSUPPORTED_FILE' || isMissing(error)) return undefined; throw error; }
      }));
      entries = supported.filter((item): item is FileEntry => Boolean(item));
    } else {
      const sftp = await this.remote(location);
      const names = await new Promise<import('ssh2').FileEntry[]>((resolve, reject) => sftp.readdir(location.path, (error, value) => error ? reject(error) : resolve(value)));
      entries = names.filter(item => item.filename !== '.' && item.filename !== '..').flatMap(item => {
        const childPath = safeChildPath(location.path, item.filename);
        return [0o040000, 0o100000, 0o120000].includes(item.attrs.mode & 0o170000) ? [entry(item.filename, childPath, item.attrs)] : [];
      });
    }
    return { path: location.path, entries: entries.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async mkdir(input: FileLocation, recursive = false): Promise<void> {
    const location = this.normalize(input);
    if (location.side === 'local') { await fsp.mkdir(location.path, { recursive }); return; }
    if (recursive) {
      const existing = await this.exists(location);
      if (existing) { if (existing.type !== 'directory') throw new Error(`Destination is not a directory: ${location.path}`); return; }
      const parent = path.posix.dirname(location.path);
      if (parent !== location.path && parent !== '.') await this.mkdir({ ...location, path: parent }, true);
    }
    const sftp = await this.remote(location);
    try { await new Promise<void>((resolve, reject) => sftp.mkdir(location.path, error => error ? reject(error) : resolve())); }
    catch (error) { if (!recursive || (await this.exists(location))?.type !== 'directory') throw error; }
  }

  async mutate(mutation: FileMutation): Promise<void> {
    if (!mutation) throw new Error('Invalid file operation');
    const location = this.normalize(mutation.location);
    const destination = mutation.kind === 'rename' ? this.normalize({ ...location, path: mutation.newPath }) : undefined;
    await flow('mutate', { ...mutation, location, destination }, (op, arg) => this.fileIO(op, arg));
  }

  private async fileIO(op: string, arg: unknown): Promise<unknown> {
    const loc = arg as FileLocation;
    switch (op) {
      case 'stat': return this.stat(loc);
      case 'exists': return this.exists(loc);
      case 'children': return (await this.list(loc)).entries.map(child => ({...loc, path:safeChildPath(loc.path,child.name)}));
      case 'mkdir': return this.mkdir(loc);
      case 'rename': {
        const {location, destination} = arg as {location:FileLocation;destination:FileLocation};
        return this.rename(location, destination);
      }
      case 'chmod': {
        const {location, mode} = arg as {location:FileLocation;mode:number};
        if (location.side === 'local') return fsp.chmod(location.path, mode);
        const sftp = await this.remote(location);
        return new Promise<void>((resolve, reject) => sftp.chmod(location.path, mode, error => error ? reject(error) : resolve()));
      }
      case 'unlink':
      case 'rmdir': {
        if (loc.side === 'local') return fsp[op](loc.path);
        const sftp = await this.remote(loc);
        return new Promise<void>((resolve, reject) => sftp[op](loc.path, error => error ? reject(error) : resolve()));
      }
      default: throw new Error('Invalid file operation');
    }
  }

  private async rename(source: FileLocation, destination: FileLocation): Promise<void> {
    if (source.side === 'local') return fsp.rename(source.path, destination.path);
    const sftp = await this.remote(source);
    return new Promise<void>((resolve, reject) => sftp.rename(source.path, destination.path, error => error ? reject(error) : resolve()));
  }

  async readStream(input: FileLocation, start = 0): Promise<Readable> {
    const location = this.normalize(input);
    const stream = location.side === 'local' ? fs.createReadStream(location.path, { start, highWaterMark: 64 * 1024 }) : (await this.remote(location)).createReadStream(location.path, { start, highWaterMark: 64 * 1024 });
    // Attach before returning: an open error can arrive before the caller wires pipeline.
    stream.on('error', () => {});
    return stream;
  }

  async writeStream(input: FileLocation, start = 0, exclusive = false): Promise<Writable> {
    const location = this.normalize(input);
    const options = { flags: (start ? 'r+' : exclusive ? 'wx' : 'w') as 'r+' | 'wx' | 'w', start, highWaterMark: 64 * 1024, mode: 0o600 };
    let stream: Writable;
    if (location.side === 'local') stream = fs.createWriteStream(location.path, options);
    else {
      const sftp = await this.remote(location);
      let handle: Buffer | undefined; let offset = start;
      // ssh2's legacy WriteStream destroys itself in _final, which can suppress
      // finish on recent Node versions. Own the handle with a standard Writable.
      stream = new Writable({
        highWaterMark: options.highWaterMark,
        construct(callback) {
          sftp.open(location.path, options.flags, options.mode, (error, opened) => {
            if (error) return callback(error);
            handle = opened; this.emit('open', opened); callback();
          });
        },
        write(chunk: Buffer, _encoding, callback) {
          sftp.write(handle!, chunk, 0, chunk.length, offset, error => { if (!error) offset += chunk.length; callback(error); });
        },
        final(callback) {
          const opened = handle; handle = undefined;
          if (opened) sftp.close(opened, callback); else callback();
        },
        destroy(error, callback) {
          const opened = handle; handle = undefined;
          if (opened) sftp.close(opened, closeError => callback(error ?? closeError)); else callback(error);
        },
      });
    }
    stream.on('error', () => {});
    return stream;
  }

  private async decodeText(location:FileLocation, {limit,message}:{limit:number;message:string}) {
    const chunks: Buffer[] = []; let size = 0;
    const stream = await this.readStream(location);
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > limit) { stream.destroy(); throw new Error(message); }
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks); let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('Binary file / 二进制文件不能编辑'); }
    return {content, size};
  }

  private async replace(temporary:FileLocation, location:FileLocation) {
    if (location.side === 'local') return this.rename(temporary,location);
    const sftp = await this.remote(location);
    await new Promise<void>((resolve, reject) => {
      const fallback = () => sftp.rename(temporary.path, location.path, renameError => renameError ? reject(renameError) : resolve());
      const unsupported = (error: Error & { code?: number }) => error.code === 8 || /unsupported|not support/i.test(error.message);
      try { sftp.ext_openssh_rename(temporary.path, location.path, error => {
        if (!error) return resolve();
        if (!unsupported(error)) return reject(error);
        fallback();
      }); } catch (error) { if (error instanceof Error && unsupported(error)) fallback(); else reject(error); }
    });
  }

  async readText(input: FileLocation): Promise<TextDocument> {
    const location = this.normalize(input);
    return flow('readText', {location}, (op,arg) => op === 'read'
      ? this.decodeText(location,arg as {limit:number;message:string}) : this.fileIO(op,arg));
  }

  async writeText(document: TextDocument): Promise<TextDocument> {
    const {content, size, mtime} = document;
    const location = this.normalize(document.location);
    const bytes = typeof content === 'string' ? Buffer.byteLength(content) : -1;
    let owned = false;
    return flow('writeText', {location,size,mtime,bytes}, async (op,arg) => {
      const temp = arg as FileLocation;
      switch (op) {
        case 'read': return this.decodeText(location,arg as {limit:number;message:string});
        case 'writeExclusive': {
          const stream = await this.writeStream(temp, 0, true);
          await new Promise<void>((resolve,reject) => {
            stream.once('open', () => { owned = true; });
            stream.once('error',reject); stream.once('finish',resolve); stream.end(content,'utf8');
          });
          return;
        }
        case 'replace': return this.replace(temp,location);
        case 'cleanup': if (owned) await this.fileIO('unlink',temp); return;
        default: return this.fileIO(op,arg);
      }
    });
  }
}
