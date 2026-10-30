import ssh2, { type Connection } from 'ssh2';
const { Server, utils } = ssh2;
import { generateKeyPairSync } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, realpath, lstat, stat, readdir, open, rename, unlink, mkdir, rmdir, chmod, utimes, readlink, readFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';

export interface TestExecResponse { stdout?: string; stderr?: string; code?: number; delayMs?: number; hang?: boolean; reject?: boolean }
export interface TestServerOptions { port?: number; keyboardInteractive?: boolean; passphrase?: string; keyType?: 'rsa' | 'ed25519' | 'ec'; privateKey?: string; onAuth?: () => void; exec?: TestExecResponse | ((command: string) => TestExecResponse); onPty?: (size: { cols: number; rows: number }) => void; onWindowChange?: (size: { cols: number; rows: number }) => void; }

const execFileAsync = promisify(execFile);
async function ed25519FixtureKey(passphrase = ''): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'winshaw-ed25519-'));
  const keyPath = path.join(directory, 'identity');
  try {
    // ssh2 1.17's generator strips real leading zero bytes from Ed25519 public
    // keys, producing malformed keys about 1/256 times. Use OpenSSH to create
    // valid fixture data; keep the app's real key parser and authentication.
    await execFileAsync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-a', '16', '-N', passphrase, '-f', keyPath]);
    return await readFile(keyPath, 'utf8');
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/** A loopback-only fixture. Its SFTP namespace is confined to a disposable directory. */
export async function startTestServer(options: TestServerOptions = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'winshaw-ssh-')));
  const encryption: ssh2.utils.KeyPairOptions = options.passphrase ? { cipher: 'aes256-ctr', passphrase: options.passphrase, rounds: 16 } : {};
  const privateKey = options.privateKey ?? (options.keyType === 'ed25519' ? await ed25519FixtureKey(options.passphrase) : options.keyType === 'ec' ? utils.generateKeyPairSync('ecdsa', { bits: 256, ...encryption }).private : utils.generateKeyPairSync('rsa', { bits: 2048, ...encryption }).private);
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const parsedKeys = utils.parseKey(privateKey, options.passphrase);
  if (parsedKeys instanceof Error) throw parsedKeys;
  const parsed = Array.isArray(parsedKeys) ? parsedKeys[0] : parsedKeys;
  const username = 'tester', password = 'test-password';
  const clients = new Set<Connection>();
  const sockets = new Set<net.Socket>();
  const forwards = new Set<net.Server>();
  const handles = new Set<FileHandle>();
  const execCommands: string[] = [];
  const execClosedCommands: string[] = [];
  const host = '127.0.0.1';
  const server = new Server({ hostKeys: [hostKey] }, client => {
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => clients.delete(client));
    client.on('authentication', ctx => {
      options.onAuth?.();
      if (ctx.username !== username) return ctx.reject();
      if (options.keyboardInteractive) {
        if (ctx.method !== 'keyboard-interactive') return ctx.reject(['keyboard-interactive']);
        ctx.prompt([{ prompt: 'One-time code: ', echo: false }], 'Fixture', 'Enter code', answers => answers[0] === '123456' ? ctx.accept() : ctx.reject());
      } else if (ctx.method === 'password' && ctx.password === password) ctx.accept();
      else if (ctx.method === 'publickey' && ctx.key.data.equals(parsed.getPublicSSH()) && (!ctx.signature || parsed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) ctx.accept();
      else ctx.reject(['password', 'publickey', 'keyboard-interactive']);
    });
    client.on('tcpip', (accept, reject, info) => {
      if (!['127.0.0.1', 'localhost', '::1'].includes(info.destIP)) return reject();
      const socket = net.connect(info.destPort, info.destIP);
      sockets.add(socket);
      socket.once('connect', () => { const channel = accept(); channel.on('error', () => socket.destroy()); socket.pipe(channel).pipe(socket); channel.on('close', () => socket.destroy()); });
      socket.on('error', () => { try { reject(); } catch {} });
      socket.on('close', () => sockets.delete(socket));
    });
    const ownedForwards = new Map<number, net.Server>();
    client.on('request', (accept, reject, name, info) => {
      if (name === 'cancel-tcpip-forward') { ownedForwards.get(info.bindPort)?.close(); ownedForwards.delete(info.bindPort); accept?.(); return; }
      if (name !== 'tcpip-forward' || info.bindAddr !== host) { reject?.(); return; }
      const forward = net.createServer(socket => {
        sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
        const port = (forward.address() as net.AddressInfo).port;
        client.forwardOut(host, port, socket.remoteAddress ?? host, socket.remotePort ?? 0, (error, channel) => {
          if (error) return socket.destroy();
          channel.on('error', () => socket.destroy()); socket.pipe(channel).pipe(socket); channel.on('close', () => socket.destroy());
        });
      });
      forwards.add(forward); forward.on('error', () => reject?.());
      forward.listen(info.bindPort, host, () => { const port = (forward.address() as net.AddressInfo).port; ownedForwards.set(port, forward); accept?.(port); });
    });
    client.on('close', () => { for (const forward of ownedForwards.values()) forward.close(); });
    client.on('session', accept => {
      const session = accept();
      let shell: any;
      if (options.exec) session.on('exec', (acceptExec, rejectExec, info) => {
        execCommands.push(info.command);
        const response = typeof options.exec === 'function' ? options.exec(info.command) : options.exec!;
        if (response.reject) { rejectExec?.(); return; }
        const channel = acceptExec(); channel.on('error', () => {}); channel.resume();
        let timer: ReturnType<typeof setTimeout> | undefined;
        channel.once('close', () => { execClosedCommands.push(info.command); if (timer) clearTimeout(timer); });
        if (response.hang) return;
        const reply = () => {
          if (channel.destroyed) return;
          if (response.stdout) channel.write(response.stdout);
          if (response.stderr) channel.stderr.write(response.stderr);
          channel.exit(response.code ?? 0); channel.end();
        };
        if (response.delayMs) timer = setTimeout(reply, response.delayMs); else reply();
      });
      session.on('pty', (acceptPty, _reject, info) => { options.onPty?.({ cols: info.cols, rows: info.rows }); acceptPty?.(); });
      session.on('window-change', (acceptResize, _reject, info) => { options.onWindowChange?.({ cols: info.cols, rows: info.rows }); acceptResize?.(); shell?.write(`\r\nSIZE ${info.cols}x${info.rows}\r\n`); });
      session.on('shell', acceptShell => {
        shell = acceptShell(); shell.on('error', () => {});
        const decoder = new StringDecoder('utf8');
        let input = '';
        shell.write('Winshaw fixture ready\r\n$ ');
        shell.on('data', (chunk: Buffer) => {
          input += decoder.write(chunk);
          let end: number;
          while ((end = input.search(/[\r\n]/)) !== -1) {
            const command = input.slice(0, end); input = input.slice(end + 1);
            if (command === 'exit') { shell.exit(0); shell.end(); return; }
            shell.write(`${command.startsWith('echo ') ? command.slice(5) : command}\r\n$ `);
          }
        });
      });
      session.on('sftp', acceptSftp => {
        const sftp = acceptSftp(); sftp.on('error', () => {});
        const opened = new Map<string, FileHandle | { names: string[]; sent: boolean; directory: string }>();
        let sequence = 0;
        const code = utils.sftp.STATUS_CODE;
        const attrs = (item: any) => ({ mode: item.mode, uid: item.uid, gid: item.gid, size: item.size, atime: Math.floor(item.atimeMs / 1000), mtime: Math.floor(item.mtimeMs / 1000) });
        const safe = async (name: string, follow = true): Promise<string> => {
          const target = path.resolve(root, `.${path.posix.resolve('/', name)}`);
          const check = async (p: string): Promise<string> => { try { return await realpath(p); } catch (error: any) { if (error.code !== 'ENOENT') throw error; const parent = path.dirname(p); if (parent === p) throw error; return path.join(await check(parent), path.basename(p)); } };
          const resolved = await check(follow || target === root ? target : path.dirname(target));
          if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Object.assign(new Error('Outside fixture root'), { code: 'EACCES' });
          return target;
        };
        const run = (id: number, action: () => Promise<void>) => { void action().catch((error: any) => sftp.status(id, error.code === 'ENOENT' ? code.NO_SUCH_FILE : error.code === 'EACCES' ? code.PERMISSION_DENIED : code.FAILURE)); };
        const getHandle = (handle: Buffer) => { const value = opened.get(handle.toString('hex')); if (!value || !('read' in value)) throw new Error('Bad file handle'); return value; };
        const setAttrs = async (target: string, value: any) => { if (value.mode !== undefined) await chmod(target, value.mode); if (value.size !== undefined) { const file = await open(target, 'r+'); try { await file.truncate(value.size); } finally { await file.close(); } } if (value.atime !== undefined || value.mtime !== undefined) { const current = await stat(target); await utimes(target, value.atime ?? current.atime, value.mtime ?? current.mtime); } };
        sftp.on('REALPATH', (id: number, name: string) => run(id, async () => { await safe(name); const virtual = path.posix.resolve('/', name); sftp.name(id, [{ filename: virtual, longname: virtual, attrs: attrs(await stat(await safe(name))) }]); }));
        for (const event of ['STAT', 'LSTAT']) sftp.on(event, (id: number, name: string) => run(id, async () => sftp.attrs(id, attrs(await (event === 'LSTAT' ? lstat : stat)(await safe(name, event !== 'LSTAT'))))));
        sftp.on('FSTAT', (id: number, handle: Buffer) => run(id, async () => sftp.attrs(id, attrs(await getHandle(handle).stat()))));
        sftp.on('OPENDIR', (id: number, name: string) => run(id, async () => { const directory = await safe(name); const key = Buffer.from(String(++sequence)); opened.set(key.toString('hex'), { names: await readdir(directory), sent: false, directory }); sftp.handle(id, key); }));
        sftp.on('READDIR', (id: number, handle: Buffer) => run(id, async () => { const value = opened.get(handle.toString('hex')); if (!value || !('names' in value)) throw new Error('Bad directory handle'); if (value.sent) { sftp.status(id, code.EOF); return; } value.sent = true; const entries = await Promise.all(value.names.map(async name => ({ filename: name, longname: name, attrs: attrs(await lstat(path.join(value.directory, name))) }))); if (entries.length) sftp.name(id, entries); else sftp.status(id, code.EOF); }));
        sftp.on('OPEN', (id: number, name: string, flags: number, attributes: any) => run(id, async () => { const file = await open(await safe(name), utils.sftp.flagsToString(flags) || 'r', attributes.mode ?? 0o644); handles.add(file); const key = Buffer.from(String(++sequence)); opened.set(key.toString('hex'), file); sftp.handle(id, key); }));
        sftp.on('READ', (id: number, handle: Buffer, offset: number, length: number) => run(id, async () => { const buffer = Buffer.alloc(Math.min(length, 65536)); const { bytesRead } = await getHandle(handle).read(buffer, 0, buffer.length, offset); if (bytesRead) sftp.data(id, buffer.subarray(0, bytesRead)); else sftp.status(id, code.EOF); }));
        sftp.on('WRITE', (id: number, handle: Buffer, offset: number, data: Buffer) => run(id, async () => { const file = getHandle(handle); let written = 0; while (written < data.length) written += (await file.write(data, written, data.length - written, offset + written)).bytesWritten; sftp.status(id, code.OK); }));
        sftp.on('CLOSE', (id: number, handle: Buffer) => run(id, async () => { const value = opened.get(handle.toString('hex')); opened.delete(handle.toString('hex')); if (value && 'read' in value) { handles.delete(value); await value.close(); } sftp.status(id, code.OK); }));
        sftp.on('SETSTAT', (id: number, name: string, attributes: any) => run(id, async () => { await setAttrs(await safe(name), attributes); sftp.status(id, code.OK); }));
        sftp.on('FSETSTAT', (id: number, handle: Buffer, attributes: any) => run(id, async () => { const file = getHandle(handle); if (attributes.mode !== undefined) await file.chmod(attributes.mode); if (attributes.size !== undefined) await file.truncate(attributes.size); if (attributes.atime !== undefined && attributes.mtime !== undefined) await file.utimes(attributes.atime, attributes.mtime); sftp.status(id, code.OK); }));
        sftp.on('RENAME', (id: number, from: string, to: string) => run(id, async () => { await rename(await safe(from, false), await safe(to, false)); sftp.status(id, code.OK); }));
        for (const [event, operation] of [['REMOVE', unlink], ['RMDIR', rmdir]] as const) sftp.on(event, (id: number, name: string) => run(id, async () => { await operation(await safe(name, false)); sftp.status(id, code.OK); }));
        sftp.on('MKDIR', (id: number, name: string, attributes: any) => run(id, async () => { await mkdir(await safe(name), { mode: attributes.mode ?? 0o755 }); sftp.status(id, code.OK); }));
        sftp.on('READLINK', (id: number, name: string) => run(id, async () => { const link = await readlink(await safe(name, false)); sftp.name(id, [{ filename: link, longname: link, attrs: { mode: 0, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 } }]); }));
        sftp.on('close', () => { for (const value of opened.values()) if ('read' in value) { handles.delete(value); void value.close().catch(() => {}); } opened.clear(); });
      });
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? 0, host, resolve); });
  const port = (server.address() as net.AddressInfo).port;
  return { host, port, username, password, root, privateKey, execCommands, execClosedCommands, async close() { for (const client of clients) client.end(); for (const socket of sockets) socket.destroy(); for (const forward of forwards) forward.close(); for (const handle of handles) await handle.close().catch(() => {}); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); } };
}
