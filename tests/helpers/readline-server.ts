import ssh2, { type Connection } from 'ssh2';
import { generateKeyPairSync } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { AddressInfo } from 'node:net';

const { Server, utils } = ssh2;
export const READLINE_PROMPT = '[root@iZ2zef2gdnc4vv1s2dykq7Z release_workspace_20261030/build_assets]# ';
export interface PtySize { cols: number; rows: number }
interface GeometryEvent extends PtySize { at: number }
export interface ReadlineSession {
  id: number;
  ptyRequest?: GeometryEvent & { term: string };
  windowChanges: GeometryEvent[];
  actualSizes: (GeometryEvent & { source: string })[];
  input: Buffer[];
  output: Buffer[];
  stderr: string[];
  pid?: number;
  closed: boolean;
  snapshot(): Promise<PtySize>;
}

/** Loopback SSH transports bytes to /bin/bash's real local Readline, never an echo substitute. */
export async function startReadlineServer(options: { gateAuthentication?: boolean; prompt?: string } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'winshaw-readline-'));
  await writeFile(path.join(root, 'inputrc'), 'set editing-mode emacs\nset enable-bracketed-paste off\nset horizontal-scroll-mode off\n');
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const clients = new Set<Connection>();
  const children = new Set<ChildProcessWithoutNullStreams>();
  const sessions: ReadlineSession[] = [];
  const events: { at: number; type: string; session?: number; [key: string]: unknown }[] = [];
  const pendingAuth = new Set<() => void>();
  let authenticationReleased = !options.gateAuthentication;
  let closing = false;
  const host = '127.0.0.1', username = 'readline-fixture', password = 'local-readline-only';
  const record = (type: string, extra: Record<string, unknown> = {}) => events.push({ at: Date.now(), type, ...extra });
  const server = new Server({ hostKeys: [hostKey] }, client => {
    const ownedSessions: ReadlineSession[] = [];
    clients.add(client);
    client.on('error', error => record('client-error', { message: error.message }));
    client.on('close', () => clients.delete(client));
    client.on('authentication', context => {
      if (context.username !== username || context.method !== 'password' || context.password !== password) { context.reject(['password']); return; }
      const accept = () => { pendingAuth.delete(accept); if (!closing) { record('authentication-released'); context.accept(); } };
      if (authenticationReleased) accept();
      else { pendingAuth.add(accept); record('authentication-gated'); }
    });
    client.on('session', accept => {
      const session = accept();
      let child: ChildProcessWithoutNullStreams | undefined;
      let sequence = 0;
      let pendingSize: PtySize | undefined;
      const requests = new Map<number, { resolve: (size: PtySize) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
      const send = (value: Record<string, unknown>) => { if (child && child.stdin.writable) child.stdin.write(`${JSON.stringify(value)}\n`); };
      const item: ReadlineSession = {
        id: sessions.length + 1, windowChanges: [], actualSizes: [], input: [], output: [], stderr: [], closed: false,
        snapshot: () => new Promise((resolve, reject) => {
          if (!child || item.closed) { reject(new Error('Readline PTY is not running')); return; }
          const request = ++sequence;
          const timer = setTimeout(() => { requests.delete(request); reject(new Error('Readline PTY snapshot timed out')); }, 3000);
          requests.set(request, { resolve, reject, timer });
          send({ type: 'snapshot', request });
        }),
      };
      // Only shell sessions belong in sessions; system-detection exec probes do not create PTYs.
      session.on('pty', (acceptPty, _reject, info) => {
        item.ptyRequest = { at: Date.now(), cols: info.cols, rows: info.rows, term: info.term };
        pendingSize = { cols: info.cols, rows: info.rows };
        record('pty-request', { session: item.id, ...info }); acceptPty?.();
      });
      session.on('window-change', (acceptResize, _reject, info) => {
        const size = { cols: info.cols, rows: info.rows };
        item.windowChanges.push({ at: Date.now(), ...size }); pendingSize = size;
        record('window-change', { session: item.id, ...size });
        if (child) send({ type: 'resize', ...size });
        acceptResize?.();
      });
      session.on('shell', acceptShell => {
        const channel = acceptShell();
        sessions.push(item); ownedSessions.push(item); item.id = sessions.length;
        const size = pendingSize ?? { cols: 80, rows: 24 };
        child = spawn('python3', ['-u', fileURLToPath(new URL('./readline-pty.py', import.meta.url)), root, String(size.cols), String(size.rows), options.prompt ?? READLINE_PROMPT], { stdio: ['pipe', 'pipe', 'pipe'] });
        children.add(child);
        child.stdin.on('error', error => {
          if (!closing && !item.closed) item.stderr.push(error.message);
        });
        child.stderr.on('data', (data: Buffer) => item.stderr.push(data.toString()));
        channel.on('error', () => {});
        channel.on('data', (data: Buffer) => { item.input.push(Buffer.from(data)); send({ type: 'write', data: data.toString('base64') }); });
        channel.once('close', () => { send({ type: 'stop' }); child?.stdin.end(); });
        const lines = createInterface({ input: child.stdout });
        lines.on('line', line => {
          try {
            const message = JSON.parse(line);
            if (message.type === 'data') { const data = Buffer.from(message.data, 'base64'); item.output.push(data); if (!channel.destroyed) channel.write(data); }
            else if (message.type === 'ready' || message.type === 'size' || message.type === 'snapshot') {
              if (message.type === 'ready') { item.pid = message.pid; record('shell-ready', { session: item.id, pid: message.pid }); }
              const actual = { cols: message.cols, rows: message.rows };
              item.actualSizes.push({ at: Date.now(), source: message.type, ...actual });
              const request = requests.get(message.request);
              if (request) { requests.delete(message.request); clearTimeout(request.timer); request.resolve(actual); }
            } else if (message.type === 'exit') record('shell-exit', { session: item.id, status: message.status });
          } catch (error) { item.stderr.push(`Protocol error: ${String(error)}: ${line}`); }
        });
        child.on('error', error => { item.stderr.push(error.message); channel.stderr.write(error.message); channel.exit(1); channel.end(); });
        child.once('close', () => {
          item.closed = true; children.delete(child!); lines.close();
          for (const request of requests.values()) { clearTimeout(request.timer); request.reject(new Error('Readline PTY closed')); }
          requests.clear(); if (!channel.destroyed) { channel.exit(0); channel.end(); }
        });
      });
      session.on('exec', (acceptExec, rejectExec, info) => {
        const channel = acceptExec(); channel.on('error', () => {}); channel.resume();
        // The size probe does not type into Readline or change its current line.
        if (info.command === 'stty size' || info.command === 'winshaw-geometry') {
          const current = [...ownedSessions].reverse().find(value => !value.closed);
          if (!current) { channel.exit(1); channel.end(); return; }
          void current.snapshot().then(size => { channel.write(info.command === 'stty size' ? `${size.rows} ${size.cols}\n` : `${JSON.stringify(size)}\n`); channel.exit(0); channel.end(); }, error => { channel.stderr.write(String(error)); channel.exit(1); channel.end(); });
        } else if (info.command.includes('uname')) { channel.write(`${process.platform === 'darwin' ? 'Darwin' : 'Linux'}\n`); channel.exit(0); channel.end(); }
        else { channel.exit(127); channel.end(); }
      });
      session.on('sftp', acceptSftp => {
        const sftp = acceptSftp(); sftp.on('error', () => {});
        const attrs = { mode: 0o40700, uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, size: 0, atime: 0, mtime: 0 };
        sftp.on('REALPATH', (request: number) => sftp.name(request, [{ filename: '/', longname: '/', attrs }]));
        for (const event of ['STAT', 'LSTAT', 'FSTAT']) sftp.on(event, (request: number) => sftp.attrs(request, attrs));
        sftp.on('OPENDIR', (request: number) => sftp.handle(request, Buffer.from('root')));
        sftp.on('READDIR', (request: number) => sftp.status(request, utils.sftp.STATUS_CODE.EOF));
        sftp.on('CLOSE', (request: number) => sftp.status(request, utils.sftp.STATUS_CODE.OK));
        sftp.on('OPEN', (request: number) => sftp.status(request, utils.sftp.STATUS_CODE.PERMISSION_DENIED));
      });
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
  return {
    host, port: (server.address() as AddressInfo).port, username, password, root, sessions, events,
    get pendingAuthenticationCount() { return pendingAuth.size; },
    releaseAuthentication() { authenticationReleased = true; for (const accept of [...pendingAuth]) accept(); },
    async close() {
      closing = true; pendingAuth.clear();
      for (const client of clients) client.end();
      const exits = [...children].map(child => new Promise<void>(resolve => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
        const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 3500);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        if (child.stdin.writable) { child.stdin.write('{"type":"stop"}\n'); child.stdin.end(); }
      }));
      await Promise.all(exits);
      for (const client of clients) client.end();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
}
