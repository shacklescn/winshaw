import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppEvent, FileEntry, FileLocation, TransferAction, TransferRequest, TransferTask } from '../shared/types';
import { FileService, safeChildPath } from './files';

interface Job {
  task: TransferTask;
  kind: FileEntry['type'];
  source: FileEntry;
  parent?: string;
  owned: boolean;
  partial?: { size: number; mtime: number };
  resume: boolean;
  restart: boolean;
  abort?: AbortController;
  streams?: [Readable, Writable];
  settled?: Promise<void>;
  forcedError?: string;
}
const snapshot = (task: TransferTask): TransferTask => ({ ...task, source: { ...task.source }, destination: { ...task.destination } });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** In-memory queue: partial ownership intentionally never survives application restart. */
export class TransferService {
  private jobs = new Map<string, Job>();
  private active = new Set<string>();
  private rebinding = new Set<string>();
  private disposed = false;
  private pumpPending = false;
  constructor(private readonly files: FileService, private readonly emit: (event: AppEvent) => void) {}

  private sameEndpoint(a: FileLocation, b: FileLocation): boolean { return this.files.endpointKey(a) === this.files.endpointKey(b); }
  private same(a: FileLocation, b: FileLocation): boolean { return this.sameEndpoint(a, b) && a.path === b.path; }
  private destinationsOverlap(a: FileLocation, b: FileLocation): boolean {
    return this.sameEndpoint(a, b) && (a.path === b.path || a.path.startsWith(`${b.path.replace(/\/$/, '')}/`) || b.path.startsWith(`${a.path.replace(/\/$/, '')}/`));
  }

  list(): TransferTask[] { return [...this.jobs.values()].map(job => snapshot(job.task)); }
  hasActive(): boolean { return [...this.jobs.values()].some(job => ['queued', 'running', 'paused'].includes(job.task.status)); }
  private publish(job: Job): void { this.emit({ type: 'transfer', task: snapshot(job.task) }); }

  async enqueue(request: TransferRequest): Promise<TransferTask[]> {
    if (this.disposed) throw new Error('Transfer queue is closed');
    if (!request || !['skip', 'overwrite', 'rename'].includes(request.conflict)) throw new Error('Invalid conflict policy');
    const source = this.files.normalize(request.source), destination = this.files.normalize(request.destination);
    if (this.same(source, destination)) throw new Error('Source and destination are identical');
    const root = await this.files.stat(source);
    if (root.type === 'directory' && this.sameEndpoint(source, destination) && destination.path.startsWith(`${source.path.replace(/\/$/, '')}/`)) {
      throw new Error('Cannot copy a directory into itself');
    }
    const created: Job[] = [];
    const expand = async (src: FileLocation, dest: FileLocation, metadata: FileEntry, parent?: string): Promise<void> => {
      // Resolve renamed directory before expanding children so they use its final path.
      if (metadata.type === 'directory' && request.conflict === 'rename' && await this.files.exists(dest)) dest = await this.unusedName(dest, created);
      const task: TransferTask = {
        source: src, destination: dest, conflict: request.conflict,
        id: randomUUID(), name: path.posix.basename(src.path), status: metadata.type === 'symlink' ? 'skipped' : 'queued',
        transferred: 0, total: metadata.type === 'file' ? metadata.size : 0, speed: 0, createdAt: Date.now(),
        ...(metadata.type === 'symlink' ? { error: 'Skipped symlink: symbolic links are not followed', completedAt: Date.now() } : {}),
      };
      const job: Job = { task, kind: metadata.type, source: metadata, parent, owned: false, resume: false, restart: false };
      created.push(job);
      if (metadata.type === 'directory') {
        const listing = await this.files.list(src);
        for (const child of listing.entries) {
          const sourcePath = safeChildPath(listing.path, child.name);
          const destinationPath = safeChildPath(dest.path, child.name);
          await expand({ ...src, path: sourcePath }, { ...dest, path: destinationPath }, child, task.id);
        }
      }
    };
    await expand(source, destination, root);
    if (this.disposed) throw new Error('Transfer queue is closed');
    for (const job of created) { this.jobs.set(job.task.id, job); this.publish(job); }
    this.pump();
    return created.map(job => snapshot(job.task));
  }

  private async unusedName(location: FileLocation, pending: Job[] = []): Promise<FileLocation> {
    const extension = path.posix.extname(location.path), stem = extension ? location.path.slice(0, -extension.length) : location.path;
    for (let n = 1; n < 10000; n++) {
      const candidate = { ...location, path: `${stem} (${n})${extension}` };
      if (![...this.jobs.values(), ...pending].some(job => this.same(job.task.destination, candidate) && !['cancelled', 'failed'].includes(job.task.status)) && !await this.files.exists(candidate)) return candidate;
    }
    throw new Error('No available rename destination');
  }

  private pump(): void {
    if (this.disposed || this.pumpPending) return;
    this.pumpPending = true;
    queueMicrotask(() => {
      this.pumpPending = false;
      if (this.disposed) return;
      for (const job of this.jobs.values()) {
        if (this.active.size >= 2) break;
        if (job.task.status !== 'queued' || this.active.has(job.task.id) || this.rebinding.has(job.task.id)) continue;
        // Reserve destination paths before any asynchronous stat/open. Directory
        // reservations also exclude descendants until their mkdir has settled.
        if ([...this.active].some(id => {
          const active = this.jobs.get(id);
          return active && this.destinationsOverlap(active.task.destination, job.task.destination);
        })) continue;
        const parent = job.parent && this.jobs.get(job.parent);
        if (parent && parent.task.status !== 'completed') {
          if (['failed', 'cancelled', 'skipped'].includes(parent.task.status)) {
            job.task.status = parent.task.status === 'skipped' ? 'skipped' : 'failed';
            job.task.error = `Parent directory ${parent.task.status}: ${parent.task.destination.path}`;
            job.task.completedAt = Date.now(); this.publish(job);
          }
          continue;
        }
        this.active.add(job.task.id);
        job.task.status = 'running'; job.task.speed = 0; job.task.error = undefined; job.task.completedAt = undefined;
        job.abort = new AbortController(); this.publish(job);
        job.settled = this.run(job).finally(() => {
          this.active.delete(job.task.id); job.abort = undefined; job.streams = undefined; this.pump();
        });
      }
    });
  }

  private checkStopped(job: Job): void {
    if (job.forcedError) throw new Error(job.forcedError);
    job.abort?.signal.throwIfAborted();
  }

  private async run(job: Job): Promise<void> {
    const task = job.task;
    let openedThisRun = false;
    try {
      const source = await this.files.stat(task.source); this.checkStopped(job);
      if (source.type !== job.kind) throw new Error('Source file type changed');
      if (job.resume && (source.size !== job.source.size || source.mtime !== job.source.mtime)) throw new Error('Source changed: retry a complete transfer / 源文件已改变');
      if (job.restart) { job.source = source; task.total = source.type === 'file' ? source.size : 0; }
      if (!job.resume && !job.restart && (source.size !== job.source.size || source.mtime !== job.source.mtime)) throw new Error('Source changed before transfer');
      let target = await this.files.exists(task.destination); this.checkStopped(job);
      if (job.kind === 'directory') {
        if (target && target.type !== 'directory') {
          if (task.conflict === 'skip') { this.skip(job, 'Destination exists'); return; }
          throw new Error('Destination exists and is not a directory');
        }
        await this.files.mkdir(task.destination, true); this.checkStopped(job);
        this.complete(job); return;
      }
      if (job.kind !== 'file') { this.skip(job, 'Skipped symlink'); return; }
      let offset = 0;
      if (job.resume) {
        if (!job.owned || !job.partial || !target || target.type !== 'file' || target.size !== job.partial.size || target.mtime !== job.partial.mtime || target.size > source.size) {
          job.owned = false; job.partial = undefined;
          throw new Error('Partial destination changed or missing; retry a complete transfer');
        }
        offset = target.size;
      } else if (target) {
        if (task.conflict === 'skip' && !(job.restart && job.owned && job.partial && target.type === 'file' && target.size === job.partial.size && target.mtime === job.partial.mtime)) {
          this.skip(job, 'Destination exists; default policy skips'); return;
        }
        const ownPartial = job.restart && job.owned && job.partial && target.type === 'file' && target.size === job.partial.size && target.mtime === job.partial.mtime;
        if (task.conflict === 'rename' && !ownPartial) {
          task.destination = await this.unusedName(task.destination); target = undefined; job.owned = false; job.partial = undefined; this.publish(job);
        } else if (target.type !== 'file') throw new Error('Refusing to overwrite directory or symlink');
      }
      if (this.same(task.source, task.destination)) throw new Error('Source and destination are identical');
      if (target && await this.files.sameFile(task.source, task.destination)) throw new Error('Source and destination refer to the same file');
      await this.files.mkdir({ ...task.destination, path: path.posix.dirname(task.destination.path) }, true); this.checkStopped(job);
      task.transferred = offset;
      const read = await this.files.readStream(task.source, offset);
      // Ensure errors from the source are handled even if opening the target fails.
      let write: Writable;
      try { write = await this.files.writeStream(task.destination, offset, !target && !offset); }
      catch (error) { read.destroy(); throw error; }
      job.streams = [read, write];
      this.checkStopped(job);
      const started = Date.now(); let lastEmitted = 0; let first = true;
      const meter = new Transform({ transform: (chunk: Buffer, _encoding, callback) => {
        task.transferred += chunk.length;
        const now = Date.now(); task.speed = Math.round((task.transferred - offset) * 1000 / Math.max(1, now - started));
        if (first || now - lastEmitted >= 100) { first = false; lastEmitted = now; this.publish(job); }
        callback(null, chunk);
      } });
      // Ownership begins only once the exclusive open succeeded, never merely from stat.
      write.once('open', () => { openedThisRun = true; job.owned = true; });
      await pipeline(read, meter, write, { signal: job.abort!.signal });
      job.owned = true;
      this.checkStopped(job);
      const afterSource = await this.files.stat(task.source), afterTarget = await this.files.stat(task.destination); this.checkStopped(job);
      if (afterSource.size !== source.size || afterSource.mtime !== source.mtime) throw new Error('Source changed during transfer');
      if (afterTarget.type !== 'file' || afterTarget.size !== source.size || task.transferred !== source.size) throw new Error('Transfer size mismatch');
      task.transferred = source.size; job.partial = undefined; job.resume = false; job.restart = false;
      this.complete(job);
    } catch (error) {
      for (const stream of job.streams ?? []) stream.destroy();
      // Pipeline has closed both streams before yielding; capture only this task's bytes.
      if (openedThisRun && job.owned && job.kind === 'file') {
        try {
          const partial = await this.files.stat(task.destination);
          if (partial.type === 'file' && partial.size <= task.total) { job.partial = { size: partial.size, mtime: partial.mtime }; task.transferred = partial.size; }
        } catch { job.partial = undefined; }
      }
      task.speed = 0;
      if (job.forcedError || !['paused', 'cancelled'].includes(task.status)) {
        task.status = 'failed'; task.error = job.forcedError ?? message(error); task.completedAt = Date.now();
      }
      this.publish(job);
    }
  }

  private complete(job: Job): void { job.task.status = 'completed'; job.task.speed = 0; job.task.completedAt = Date.now(); this.publish(job); }
  private skip(job: Job, reason: string): void { job.task.status = 'skipped'; job.task.error = reason; job.task.speed = 0; job.task.completedAt = Date.now(); this.publish(job); }

  async control(id: string, action: TransferAction): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Unknown transfer task');
    if (!['pause', 'resume', 'cancel', 'retry', 'remove'].includes(action)) throw new Error('Invalid transfer action');
    const task = job.task;
    if (action === 'pause' || action === 'cancel') {
      if (!['queued', 'running', 'paused'].includes(task.status)) return;
      task.status = action === 'pause' ? 'paused' : 'cancelled'; task.speed = 0;
      if (action === 'cancel') task.completedAt = Date.now();
      job.abort?.abort(); this.publish(job);
      if (action === 'cancel') {
        // Keep cancelled children visible even when the parent row is removed.
        for (const child of this.jobs.values()) {
          let parent = child.parent;
          while (parent && parent !== id) parent = this.jobs.get(parent)?.parent;
          if (parent === id && ['queued', 'running', 'paused'].includes(child.task.status)) {
            child.task.status = 'cancelled'; child.task.speed = 0; child.task.completedAt = Date.now();
            child.abort?.abort(); this.publish(child);
          }
        }
      }
      await job.settled;
      if (action === 'cancel') await Promise.all([...this.jobs.values()].filter(child => child.task.status === 'cancelled').map(child => child.settled));
      this.pump();
      return;
    }
    if (action === 'remove') {
      if (['queued', 'running', 'paused'].includes(task.status)) await this.control(id, 'cancel');
      this.jobs.delete(id); this.emit({ type: 'transfer-removed', id }); return;
    }
    if (this.disposed) throw new Error('Transfer queue is closed');
    if (action === 'resume' && task.status !== 'paused') return;
    if (action === 'retry' && !['failed', 'cancelled', 'skipped'].includes(task.status)) return;
    await job.settled;
    job.resume = action === 'resume' && job.owned;
    job.restart = action === 'retry'; job.forcedError = undefined;
    if (job.restart) task.transferred = 0;
    task.status = 'queued'; task.error = undefined; task.completedAt = undefined; this.publish(job); this.pump();
  }

  /** Called by main on lost/closed SSH connections, including paused and queued work. */
  failConnection(connectionId: string): void {
    for (const job of this.jobs.values()) {
      const involves = [job.task.source, job.task.destination].some(location => location.side === 'remote' && location.connectionId === connectionId);
      if (!involves || !['queued', 'running', 'paused'].includes(job.task.status)) continue;
      job.forcedError = 'SSH connection closed / SSH 连接已断开'; job.task.status = 'failed'; job.task.error = job.forcedError;
      job.task.speed = 0; job.task.completedAt = Date.now(); job.abort?.abort();
      for (const stream of job.streams ?? []) stream.destroy(new Error(job.forcedError));
      this.publish(job);
    }
  }

  /** Main verifies same session/host/port/user before rebinding a manual reconnect. */
  async rebindConnection(oldId: string, newId: string): Promise<void> {
    if (typeof oldId !== 'string' || !oldId || typeof newId !== 'string' || !newId) throw new Error('Invalid SSH connection id');
    if (oldId === newId || this.disposed) return;
    const eligible = (job: Job) => ['queued', 'paused', 'failed'].includes(job.task.status);
    const targets = [...this.jobs.values()].filter(job => eligible(job) && [job.task.source, job.task.destination].some(location => location.side === 'remote' && location.connectionId === oldId));
    for (const job of targets) this.rebinding.add(job.task.id);
    try {
      // A failed task may still be closing old transport handles and recording a
      // partial. Do not let that cleanup accidentally stat the new connection.
      await Promise.allSettled(targets.map(job => job.settled));
      for (const job of targets) {
        if (!eligible(job) || !this.jobs.has(job.task.id)) continue;
        for (const key of ['source', 'destination'] as const) {
          const location = job.task[key];
          if (location.side === 'remote' && location.connectionId === oldId) job.task[key] = { ...location, connectionId: newId };
        }
        this.publish(job);
      }
    } finally {
      for (const job of targets) this.rebinding.delete(job.task.id);
      this.pump();
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) {
      if (!['queued', 'running', 'paused'].includes(job.task.status)) continue;
      job.task.status = 'cancelled'; job.task.speed = 0; job.task.completedAt = Date.now(); job.abort?.abort();
      for (const stream of job.streams ?? []) stream.destroy();
      this.publish(job);
    }
  }
}
