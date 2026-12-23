import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import type { Readable, Writable } from 'node:stream';
import { ZmodemChannel, type ZmodemFiles } from './zmodem';
import { StringDecoder } from 'node:string_decoder';
import type { AppEvent, ConnectionInfo } from '../shared/types';

interface LocalShell {
  info: ConnectionInfo;
  child: ChildProcess;
  stdin: Writable;
  zmodem?: ZmodemChannel;
  control?: Writable;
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
// so later window-size changes can be applied with `stty`, then becomes the user's login shell.
const TTY_MARKER = /\x1b\]7777;winshaw-tty;([^\x07]*)\x07/;
const TTY_PATH = /^\/dev\/(?:ttys\d+|pts\/\d+)$/;
// The default geometry is set before the marker so it can never overwrite a resize sent afterwards.
const BOOT = `stty rows ${INITIAL.rows} cols ${INITIAL.cols} 2>/dev/null; printf '\\033]7777;winshaw-tty;%s\\007' "$(tty)"; exec "$0" -l`;
// macOS /usr/bin/script provides the pseudo terminal. It rejects socket stdin, so input is relayed
// through `cat`; when the shell exits the whole process group is hung up so `cat` does not linger.
const DARWIN_LAUNCHER = 'cat | { /usr/bin/script -q /dev/null /bin/sh -c "$0" "$1"; kill -HUP 0; }';
const LINUX_SCRIPT_LAUNCHER = 'cat | { /usr/bin/script -q -f -c "/bin/sh -c \\"$0\\" \\"$1\\"" /dev/null; kill -HUP 0; }';
// On Linux (e.g. Docker containers), Python's stdlib pty module provides a native resizable PTY
// with fd 3 dedicated to out-of-band TIOCSWINSZ resize commands and zero native npm compilation.
const PYTHON_PTY_HELPER = [
  'import fcntl,os,pty,select,signal,struct,sys,termios',
  'shell,rows,cols=sys.argv[1],int(sys.argv[2]),int(sys.argv[3])',
  'pid,fd=pty.fork()',
  "if pid==0: os.execv(shell,[shell,'-l'])",
  'def set_size(r,c):',
  " try: fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',r,c,0,0))",
  ' except OSError: pass',
  'def write_all(dst,data):',
  ' v=memoryview(data)',
  ' while v:',
  '  n=os.write(dst,v)',
  '  if n<=0: return False',
  '  v=v[n:]',
  ' return True',
  'set_size(rows,cols)',
  'def cleanup(*_):',
  ' try: os.killpg(pid,signal.SIGHUP)',
  ' except OSError: pass',
  'signal.signal(signal.SIGHUP,cleanup)',
  'signal.signal(signal.SIGTERM,cleanup)',
  'ctl=True;buf=b""',
  'while True:',
  ' fds=[fd,0]+([3] if ctl else [])',
  ' try: r,_,_=select.select(fds,[],[])',
  ' except InterruptedError: continue',
  ' if fd in r:',
  '  try: d=os.read(fd,16384)',
  '  except OSError: d=b""',
  '  if not d: break',
  '  try:',
  '   if not write_all(1,d): break',
  '  except OSError: break',
  ' if 0 in r:',
  '  try: d=os.read(0,16384)',
  '  except OSError: d=b""',
  '  if not d: cleanup(); break',
  '  try:',
  '   if not write_all(fd,d): break',
  '  except OSError: break',
  ' if ctl and 3 in r:',
  '  try: c=os.read(3,1024)',
  '  except OSError: c=b""',
  '  if not c: ctl=False; continue',
  '  buf=(buf+c)[-4096:]',
  '  while b"\\n" in buf:',
  '   line,buf=buf.split(b"\\n",1)',
  '   p=line.decode("ascii","ignore").split()',
  '   if len(p)==2 and p[0].isdigit() and p[1].isdigit(): set_size(int(p[0]),int(p[1]))',
  'try: os.waitpid(pid,0)',
  'except OSError: pass',
].join('\n');

/** Local tabs default to bash; the account shell is only a fallback when bash is unavailable. */
function defaultShell(): string {
  let shell: string | undefined;
  try { shell = userInfo().shell || undefined; } catch { /* Fall back to the environment. */ }
  for (const candidate of ['/bin/bash', '/usr/bin/bash', shell, process.env.SHELL, '/bin/zsh', '/bin/sh']) if (candidate && candidate.startsWith('/') && existsSync(candidate)) return candidate;
  return '/bin/sh';
}
function findExecutable(candidates: string[]): string | undefined {
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return undefined;
}
function utf8Locale(): string {
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.replace('-', '_');
  return /^[a-z]{2}_[A-Z]{2}$/.test(locale) ? `${locale}.UTF-8` : 'C.UTF-8';
}
function shellEnvironment(homeDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('ELECTRON_') && !key.startsWith('WINSHAW_') && key !== 'NODE_OPTIONS') env[key] = value;
  env.TERM = 'xterm-256color'; env.COLORTERM = 'truecolor'; env.TERM_PROGRAM = 'winshaw';
  env.HOME ||= homeDir;
  // macOS /bin/bash otherwise prints "The default interactive shell is now zsh" on every tab.
  env.BASH_SILENCE_DEPRECATION_WARNING = '1';
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = utf8Locale();
  return env;
}

/** Local login shells, presented to the renderer as connections so they share the tab and terminal UI. */
export class LocalShellService {
  private readonly shells = new Map<string, LocalShell>();
  private readonly cwd: string;
  constructor(private readonly emitEvent: (event: AppEvent) => void, private readonly options?: { cwd?: string; zmodem?: ZmodemFiles }) {
    this.cwd = options?.cwd || homedir();
  }

  has(id: string): boolean { return this.shells.has(id); }
  open(): ConnectionInfo {
    const shell = defaultShell();
    const cwd = existsSync(this.cwd) ? this.cwd : homedir();
    const env = shellEnvironment(homedir());
    const python3 = findExecutable(['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3', '/Library/Frameworks/Python.framework/Versions/Current/bin/python3']);
    const preferPython = process.env.WINSHAW_PTY_BACKEND === 'python3' || (process.platform === 'linux' && Boolean(python3));

    let child: ChildProcess;
    let control: Writable | undefined;
    let needsMarker = false;
    if (preferPython && python3) {
      child = spawn(python3, ['-u', '-c', PYTHON_PTY_HELPER, shell, String(INITIAL.rows), String(INITIAL.cols)], { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
      control = child.stdio[3] as Writable;
      control.on('error', () => {});
    } else if (process.platform === 'darwin' && existsSync('/usr/bin/script')) {
      child = spawn('/bin/sh', ['-c', DARWIN_LAUNCHER, BOOT, shell], { cwd, env, detached: true, stdio: 'pipe' });
      needsMarker = true;
    } else if (process.platform === 'linux' && existsSync('/usr/bin/script')) {
      child = spawn('/bin/sh', ['-c', LINUX_SCRIPT_LAUNCHER, BOOT, shell], { cwd, env, detached: true, stdio: 'pipe' });
      needsMarker = true;
    } else {
      throw new Error('当前系统不支持本地终端');
    }

    const stdin = child.stdin as Writable;
    const stdout = child.stdout as Readable;
    const stderr = child.stderr as Readable;
    let username = 'local';
    try { username = userInfo().username; } catch { /* Keep the generic label. */ }
    const open = [...this.shells.values()].filter(item => !item.ended).length;
    const entry: LocalShell = {
      info: { id: randomUUID(), sessionId: 'local', kind: 'local', name: open ? `本地Shell (${open + 1})` : '本地Shell', host: 'localhost', username, status: 'ready', startedAt: Date.now() },
      child, stdin, control, tty: needsMarker ? undefined : '', pending: '', log: '', ended: false, size: { ...INITIAL }, applied: { ...INITIAL }, resizing: false,
    };
    this.shells.set(entry.info.id, entry);
    const decoder = new StringDecoder('utf8');
    const display = (data: Buffer) => this.output(entry, decoder.write(data));
    if (this.options?.zmodem) {
      entry.zmodem = new ZmodemChannel(stdout, stdin, this.options.zmodem, entry.info.name, display);
    } else stdout.on('data', display);
    stderr.on('data', (data: Buffer) => this.output(entry, data.toString('utf8')));
    stdin.on('error', () => {});
    const markerTimeout = needsMarker ? setTimeout(() => this.flushPending(entry), 3000) : undefined;
    child.once('error', () => { if (markerTimeout) clearTimeout(markerTimeout); this.finish(entry, '\r\n[无法启动本地 Shell]\r\n'); });
    child.once('exit', () => { if (markerTimeout) clearTimeout(markerTimeout); this.output(entry, decoder.end()); this.flushPending(entry); this.finish(entry, '\r\n[进程已完成]\r\n'); });
    this.emit(entry);
    return { ...entry.info };
  }
  write(id: string, data: string): void {
    const entry = this.shells.get(id);
    if (!entry || entry.ended || entry.stdin.destroyed) return;
    if (!entry.zmodem?.intercept(data)) entry.stdin.write(data);
  }
  writeBinary(id: string, data: unknown): void {
    // Same constraint as SSH: only xterm's classic mouse reports (ESC [ M + three bytes).
    if (typeof data !== 'string' || data.length !== 6 || !/^\x1b\[M[\x20-\xff][\x21-\xff]{2}$/.test(data)) return;
    const entry = this.shells.get(id);
    if (!entry || entry.ended || entry.stdin.destroyed) return;
    if (!entry.zmodem?.intercept(data)) entry.stdin.write(Buffer.from(data, 'latin1'));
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
      entry.tty = TTY_PATH.test(match[1]) ? match[1] : '';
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
  /** Applies geometry via Python control pipe or serialized `stty` calls. */
  private applySize(entry: LocalShell): void {
    if (entry.ended) return;
    const { cols, rows } = entry.size;
    if (cols === entry.applied.cols && rows === entry.applied.rows) return;
    if (entry.control && !entry.control.destroyed) {
      entry.applied = { cols, rows };
      entry.control.write(`${rows} ${cols}\n`);
      return;
    }
    if (!entry.tty || entry.resizing) return;
    entry.resizing = true;
    const stty = findExecutable(['/bin/stty', '/usr/bin/stty']) || 'stty';
    const flag = process.platform === 'darwin' ? '-f' : '-F';
    execFile(stty, [flag, entry.tty, 'rows', String(rows), 'cols', String(cols)], error => {
      entry.resizing = false;
      if (!error) entry.applied = { cols, rows };
      if (!error || entry.size.cols !== cols || entry.size.rows !== rows) this.applySize(entry);
    });
  }
  private kill(entry: LocalShell): void {
    try { if (entry.child.pid) process.kill(-entry.child.pid, 'SIGHUP'); } catch { /* Already exited. */ }
    entry.control?.destroy();
    entry.stdin.destroy();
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
