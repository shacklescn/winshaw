import { core, flow } from './core';
import path from 'node:path';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppEvent, FileEntry, FileLocation, TransferAction, TransferRequest, TransferTask } from '../shared/types';
import { FileService } from './files';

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

  list(): TransferTask[] { return [...this.jobs.values()].map(job => snapshot(job.task)); }
  hasActive(): boolean { return [...this.jobs.values()].some(job => ['queued', 'running', 'paused'].includes(job.task.status)); }
  private publish(job: Job): void { this.emit({ type: 'transfer', task: snapshot(job.task) }); }

  async enqueue(request: TransferRequest): Promise<TransferTask[]> {
    if (this.disposed) throw new Error('Transfer queue is closed');
    if (!request) throw new Error('Invalid conflict policy');
    const source = this.files.normalize(request.source), destination = this.files.normalize(request.destination);
    const created: Job[] = [];
    await flow('enqueue', {
      source, destination, conflict: request.conflict, same: this.sameEndpoint(source, destination), now: Date.now()
    }, async (op, arg) => {
      if (this.disposed) throw new Error('Transfer queue is closed');
      const location = arg as FileLocation;
      switch (op) {
        case 'stat': return this.files.stat(location);
        case 'exists': return !!await this.files.exists(location);
        case 'unused': return this.unusedName(location, created);
        case 'stage': created.push(arg as Job); return;
        case 'list': return this.files.list(location);
        default: throw new Error('Invalid queue operation');
      }
    });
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

  // Bound the amount of metadata sent across the Wasm boundary per decision.
  // Include active writers and immediate parents even if they are outside this batch.
  private *reservations() {
    const pending = this.jobs.values();
    while (this.active.size < 2 && !this.disposed) {
      const batch = new Map<string, Job>();
      for (const id of this.active) batch.set(id, this.jobs.get(id)!);
      const candidates = new Set<string>();
      let next: IteratorResult<Job>;
      while (!(next = pending.next()).done) {
        const job = next.value;
        if (job.task.status !== 'queued' || this.rebinding.has(job.task.id)) continue;
        const parent = job.parent && this.jobs.get(job.parent);
        if (parent) batch.set(parent.task.id, parent);
        batch.set(job.task.id, job);
        candidates.add(job.task.id);
        if (candidates.size >= 32) break;
      }
      if (!candidates.size) return;
      const queue = Array.from(batch.values(), ({task,parent}) => ({
        id: task.id, path: task.destination.path, status: task.status, parent,
        endpoint: this.active.has(task.id) || candidates.has(task.id) ? this.files.endpointKey(task.destination) : undefined,
        active: this.active.has(task.id), rebinding: !candidates.has(task.id)
      }));
      type Change = {id:string;status:'running'|'failed'|'skipped';error?:string};
      yield* core<Change[]>('schedule', queue);
      if (next.done) return;
    }
  }

  private pump(): void {
    if (this.disposed || this.pumpPending) return;
    this.pumpPending = true;
    queueMicrotask(() => {
      this.pumpPending = false;
      if (this.disposed) return;
      if (this.active.size >= 2) return;
      for (const change of this.reservations()) {
        const job = this.jobs.get(change.id);
        if (!job || job.task.status !== 'queued' || this.rebinding.has(change.id) || this.disposed) continue;
        if (change.status !== 'running') {
          job.task.status = change.status; job.task.error = change.error;
          job.task.completedAt = Date.now(); this.publish(job);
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
      const plan = await flow<{action:string;reason?:string;size?:number}>('transfer', {
        source:job.source, kind:job.kind, resume:job.resume, restart:job.restart, partial:job.partial,
        owned:job.owned, conflict:task.conflict
      }, async (op, arg) => {
        this.checkStopped(job);
        switch (op) {
          case 'source': return this.files.stat(task.source);
          case 'target': return this.files.exists(task.destination);
          case 'destination': return this.files.stat(task.destination);
          case 'restart':
            job.source = arg as FileEntry;
            task.total = job.source.type === 'file' ? job.source.size : 0;
            return;
          case 'mkdir': return this.files.mkdir(task.destination, true);
          case 'invalidate': job.owned = false; job.partial = undefined; return;
          case 'rename':
            task.destination = await this.unusedName(task.destination);
            job.owned = false; job.partial = undefined; this.publish(job);
            return;
          case 'identical': return this.same(task.source, task.destination);
          case 'alias': return this.files.sameFile(task.source, task.destination);
          case 'parent': return this.files.mkdir({ ...task.destination, path: path.posix.dirname(task.destination.path) }, true);
          case 'pipe': {
            const {offset, exclusive} = arg as {offset:number;exclusive:boolean};
            task.transferred = offset;
            const read = await this.files.readStream(task.source, offset);
            // Ensure errors from the source are handled even if opening the target fails.
            let write: Writable;
            try { write = await this.files.writeStream(task.destination, offset, exclusive); }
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
            return task.transferred;
          }
          default: throw new Error('Invalid transfer operation');
        }
      });
      this.checkStopped(job);
      if (plan.action === 'skip') return this.skip(job, plan.reason!);
      if (plan.action === 'complete') {
        task.transferred = plan.size!; job.partial = undefined; job.resume = false; job.restart = false;
      }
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
    const task = job.task;
    type Decision = {action:'stop';status:'paused'|'cancelled';cascade:boolean} | {action:'remove';cancel:boolean}
      | {action:'queue';restart:boolean};
    const decide = () => core<Decision|null>('control', {action,status:task.status,disposed:this.disposed});
    const plan = decide();
    if (!plan) return;
    if (plan.action === 'stop') {
      task.status = plan.status; task.speed = 0;
      if (plan.cascade) task.completedAt = Date.now();
      job.abort?.abort(); this.publish(job);
      if (plan.cascade) {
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
      if (plan.cascade) await Promise.all([...this.jobs.values()].filter(child => child.task.status === 'cancelled').map(child => child.settled));
      this.pump();
      return;
    }
    if (plan.action === 'remove') {
      if (plan.cancel) await this.control(id, 'cancel');
      this.jobs.delete(id); this.emit({ type: 'transfer-removed', id }); return;
    }
    await job.settled;
    if (!this.jobs.has(id) || decide()?.action !== 'queue') return;
    job.resume = !plan.restart && job.owned;
    job.restart = plan.restart; job.forcedError = undefined;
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
