import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { ZmodemChannel, type ZmodemFiles } from './zmodem';
import { StringDecoder } from 'node:string_decoder';
import type { AppEvent, ConnectionInfo } from '../shared/types';

interface LocalShell {
  info: ConnectionInfo;
  child: ChildProcessWithoutNullStreams;
  zmodem?: ZmodemChannel;
  tty?: string;
  pending: string;
  log: string;
  ended: boolean;
  size: { cols: number; rows: number };
  applied: { cols: number; rows: number };
  resizing: boolean;
}
const MAX_LOG = 2 * 1024 * 1024;
const INITIAL = { cols: 100, rows: 30 };
// The bootstrap prints the slave tty once (inside an OSC sequence that is stripped before display)
// so later window-size changes can be applied with `stty -f`, then becomes the user's login shell.
const TTY_MARKER = /\x1b\]7777;winshaw-tty;([^\x07]*)\x07/;
// The default geometry is set before the marker so it can never overwrite a resize sent afterwards.
const BOOT = `stty rows ${INITIAL.rows} cols ${INITIAL.cols} 2>/dev/null; printf '\\033]7777;winshaw-tty;%s\\007' "$(tty)"; exec "$0" -l`;
// macOS /usr/bin/script provides the pseudo terminal. It rejects socket stdin, so input is relayed
// through `cat`; when the shell exits the whole process group is hung up so `cat` does not linger.
const LAUNCHER = 'cat | { /usr/bin/script -q /dev/null /bin/sh -c "$0" "$1"; kill -HUP 0; }';

/** Local tabs default to bash; the account shell is only a fallback when bash is unavailable. */
function defaultShell(): string {
  let shell: string | undefined;
  try { shell = userInfo().shell || undefined; } catch { /* Fall back to the environment. */ }
  for (const candidate of ['/bin/bash', shell, process.env.SHELL, '/bin/zsh', '/bin/sh']) if (candidate && candidate.startsWith('/') && existsSync(candidate)) return candidate;
  return '/bin/sh';
}
function utf8Locale(): string {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.replace('-', '_');
  return /^[a-z]{2}_[A-Z]{2}$/.test(locale) ? `${locale}.UTF-8` : 'en_US.UTF-8';
}
function shellEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('ELECTRON_') && !key.startsWith('WINSHAW_') && key !== 'NODE_OPTIONS') env[key] = value;
  env.TERM = 'xterm-256color'; env.COLORTERM = 'truecolor'; env.TERM_PROGRAM = 'winshaw';
  env.HOME ||= homedir();
  // macOS /bin/bash otherwise prints "The default interactive shell is now zsh" on every tab.
  env.BASH_SILENCE_DEPRECATION_WARNING = '1';
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = utf8Locale();
  return env;
}

/** Local login shells, presented to the renderer as connections so they share the tab and terminal UI. */
export class LocalShellService {
  private readonly shells = new Map<string, LocalShell>();
  constructor(private readonly emitEvent: (event: AppEvent) => void, private readonly options?: { zmodem?: ZmodemFiles }) {}

  has(id: string): boolean { return this.shells.has(id); }
  open(): ConnectionInfo {
    if (process.platform !== 'darwin' || !existsSync('/usr/bin/script')) throw new Error('当前系统不支持本地终端');
    const shell = defaultShell();
    let username = 'local';
    try { username = userInfo().username; } catch { /* Keep the generic label. */ }
    const child = spawn('/bin/sh', ['-c', LAUNCHER, BOOT, shell], { cwd: homedir(), env: shellEnvironment(), detached: true, stdio: 'pipe' });
    const open = [...this.shells.values()].filter(item => !item.ended).length;
    const entry: LocalShell = {
      info: { id: randomUUID(), sessionId: 'local', kind: 'local', name: open ? `本地Shell (${open + 1})` : '本地Shell', host: 'localhost', username, status: 'ready', startedAt: Date.now() },
      child, pending: '', log: '', ended: false, size: { ...INITIAL }, applied: { ...INITIAL }, resizing: false,
    };
    this.shells.set(entry.info.id, entry);
    const decoder = new StringDecoder('utf8');
    const display = (data: Buffer) => this.output(entry, decoder.write(data));
    if (this.options?.zmodem) {
      entry.zmodem = new ZmodemChannel(child.stdout, child.stdin, this.options.zmodem, entry.info.name, display);
    } else child.stdout.on('data', display);
    child.stderr.on('data', (data: Buffer) => this.output(entry, data.toString('utf8')));
    child.stdin.on('error', () => {});
    const markerTimeout = setTimeout(() => this.flushPending(entry), 3000);
    child.once('error', () => { clearTimeout(markerTimeout); this.finish(entry, '\r\n[无法启动本地 Shell]\r\n'); });
    child.once('exit', () => { clearTimeout(markerTimeout); this.output(entry, decoder.end()); this.flushPending(entry); this.finish(entry, '\r\n[进程已完成]\r\n'); });
    this.emit(entry);
    return { ...entry.info };
  }
  write(id: string, data: string): void {
    const entry = this.shells.get(id);
    if (!entry || entry.ended || entry.child.stdin.destroyed) return;
    if (!entry.zmodem?.intercept(data)) entry.child.stdin.write(data);
  }
  writeBinary(id: string, data: unknown): void {
    // Same constraint as SSH: only xterm's classic mouse reports (ESC [ M + three bytes).
    if (typeof data !== 'string' || data.length !== 6 || !/^\x1b\[M[\x20-\xff][\x21-\xff]{2}$/.test(data)) return;
    const entry = this.shells.get(id);
    if (!entry || entry.ended || entry.child.stdin.destroyed) return;
    if (!entry.zmodem?.intercept(data)) entry.child.stdin.write(Buffer.from(data, 'latin1'));
  }
  resize(id: string, cols: number, rows: number): void {
    const entry = this.shells.get(id);
    if (!entry || entry.ended || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 1000) return;
    entry.size = { cols, rows };
    this.applySize(entry);
  }
  disconnect(id: string): void {
    const entry = this.shells.get(id);
    if (!entry || entry.ended) return;
    this.status(entry, 'closing');
    this.kill(entry);
    this.finish(entry);
  }
  list(): ConnectionInfo[] { return [...this.shells.values()].map(entry => ({ ...entry.info })); }
  getLog(id: string): string { return this.shells.get(id)?.log ?? ''; }
  dispose(): void { for (const id of this.shells.keys()) this.disconnect(id); }

  private output(entry: LocalShell, data: string): void {
    if (!data) return;
    if (entry.tty === undefined) {
      entry.pending += data;
      const match = TTY_MARKER.exec(entry.pending);
      if (!match) { if (entry.pending.length > 8192) this.flushPending(entry); return; }
      entry.tty = /^\/dev\/ttys\d+$/.test(match[1]) ? match[1] : '';
      data = entry.pending.replace(TTY_MARKER, ''); entry.pending = '';
      this.applySize(entry);
      if (!data) return;
    }
    entry.log = (entry.log + data).slice(-MAX_LOG);
    this.emitEvent({ type: 'terminal', connectionId: entry.info.id, data });
  }
  private flushPending(entry: LocalShell): void {
    if (entry.tty !== undefined) return;
    entry.tty = '';
    const data = entry.pending; entry.pending = '';
    if (data) this.output(entry, data);
  }
  /** Serializes `stty` calls so a burst of resize events applies only the latest geometry. */
  private applySize(entry: LocalShell): void {
    if (!entry.tty || entry.ended || entry.resizing) return;
    const { cols, rows } = entry.size;
    if (cols === entry.applied.cols && rows === entry.applied.rows) return;
    entry.resizing = true;
    execFile('/bin/stty', ['-f', entry.tty, 'rows', String(rows), 'cols', String(cols)], error => {
      entry.resizing = false;
      if (!error) entry.applied = { cols, rows };
      if (!error || entry.size.cols !== cols || entry.size.rows !== rows) this.applySize(entry);
    });
  }
  private kill(entry: LocalShell): void {
    try { if (entry.child.pid) process.kill(-entry.child.pid, 'SIGHUP'); } catch { /* Already exited. */ }
    entry.child.stdin.destroy();
  }
  private finish(entry: LocalShell, message?: string): void {
    if (entry.ended) return;
    entry.zmodem?.close();
    if (message) this.output(entry, message);
    entry.ended = true;
    this.status(entry, 'disconnected');
  }
  private status(entry: LocalShell, status: ConnectionInfo['status']): void { entry.info = { ...entry.info, status }; this.emit(entry); }
  private emit(entry: LocalShell): void { this.emitEvent({ type: 'connection', connection: { ...entry.info } }); }
}
