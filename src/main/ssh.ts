import ssh2, { type Client as SSHClient, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
const { Client } = ssh2;
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { ZmodemChannel, type ZmodemFiles } from './zmodem';
import { StringDecoder } from 'node:string_decoder';
import type { AppEvent, AuthPrompt, ConnectionInfo, Credentials, HostKeyRequest, Session, TunnelRule } from '../shared/types';
import type { RemoteSystem } from '../shared/remote-system';
import { probeRemoteSystem } from './remote-system';

interface Hooks {
  zmodem?: ZmodemFiles;
  emit(event: AppEvent): void;
  confirmHost(request: HostKeyRequest): Promise<boolean>;
  promptAuth(prompt: AuthPrompt): Promise<string[] | null>;
  resolveSession(id: string): Session | undefined;
  getCredentials(sessionId: string): Credentials | undefined;
  resolveSavedKey?(id: string): Promise<{ privateKey: string; passphrase?: string }>;
  onRemoteSystem?(session: Session, system: RemoteSystem): void;
}
/** Shared SSH transport so duplicated SSH channels multiplex over one authenticated connection. */
interface Transport {
  client: SSHClient;
  jump?: SSHClient;
  servers: Set<net.Server>;
  sockets: Set<net.Socket | ClientChannel>;
  secrets: Set<string>;
  endpoint?: string;
  systemProbes: Set<AbortController>;
  refs: Set<string>;
  closed: boolean;
}
interface ActiveConnection {
  info: ConnectionInfo;
  transport: Transport;
  shell?: ClientChannel;
  zmodem?: ZmodemChannel;
  sftp?: Promise<SFTPWrapper>;
  log: string;
  ended: boolean;
  geometry: { cols: number; rows: number };
  appliedGeometry?: { cols: number; rows: number };
  fail?: (error: Error) => void;
}
const MAX_LOG = 2 * 1024 * 1024;

/** Owns transports independently of shell channels, so exiting a shell preserves SFTP and sibling channels. */
export class SSHService {
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly systemEpochs = new Map<string, symbol>();
  constructor(private readonly hooks: Hooks) {}

  async connect(session: Session, credentials: Credentials = {}, jumpCredentialsOverride?: Credentials): Promise<ConnectionInfo> {
    const id = randomUUID();
    const transport: Transport = {
      client: new Client(), servers: new Set(), sockets: new Set(), secrets: new Set(), systemProbes: new Set(), refs: new Set([id]), closed: false,
    };
    const entry: ActiveConnection = {
      info: { id, sessionId: session.id, name: session.name, host: session.host, username: session.username, status: 'connecting', startedAt: Date.now() },
      transport, log: '', ended: false, geometry: { cols: 100, rows: 30 },
    };
    // Attach an error handler immediately, including during asynchronous key loading.
    transport.client.on('error', () => {});
    this.connections.set(id, entry);
    this.emit(entry);
    for (const value of [credentials.password, credentials.passphrase]) if (value) transport.secrets.add(value);
    try {
      const jump = this.validate(session);
      if (jump) {
        const jumpCredentials = jumpCredentialsOverride ?? (jump.auth === 'key' && jump.savedKeyId ? {} : this.hooks.getCredentials(jump.id)) ?? {};
        for (const value of [jumpCredentials.password, jumpCredentials.passphrase]) if (value) transport.secrets.add(value);
        transport.jump = new Client(); transport.jump.on('error', () => {});
        await this.openTransport(entry, transport.jump, jump, jumpCredentials);
        const socket = await new Promise<ClientChannel>((resolve, reject) => transport.jump!.forwardOut('127.0.0.1', 0, session.host, session.port, (error, stream) => error ? reject(error) : resolve(stream)));
        this.track(transport, socket);
        await this.openTransport(entry, transport.client, session, credentials, socket);
      } else await this.openTransport(entry, transport.client, session, credentials);
      this.assertOpen(entry);
      await this.openShell(entry);
      await this.openTunnels(entry, session.tunnels);
      this.assertOpen(entry);
      this.status(entry, 'ready');
      this.detectRemoteSystem(transport, transport.client, session);
      if (jump && transport.jump) this.detectRemoteSystem(transport, transport.jump, jump);
      return { ...entry.info };
    } catch (error) {
      const message = this.safeError(transport, error);
      if (!entry.ended && entry.info.status !== 'disconnected') this.status(entry, 'failed', message);
      this.cleanupConnection(entry);
      throw new Error(message);
    }
  }

  /** Opens a new shell channel over an existing authenticated SSH transport without re-authenticating. */
  async duplicateChannel(sourceId: string): Promise<ConnectionInfo> {
    const source = this.connections.get(sourceId);
    if (!source || source.ended || source.info.status !== 'ready' || source.transport.closed) throw new Error('当前 SSH 连接未就绪，无法复制 SSH 渠道');
    const session = this.hooks.resolveSession(source.info.sessionId);
    const id = randomUUID();
    const entry: ActiveConnection = {
      info: { id, sessionId: source.info.sessionId, name: session?.name || source.info.name, host: source.info.host, username: source.info.username, status: 'connecting', startedAt: Date.now() },
      transport: source.transport, log: '', ended: false, geometry: { ...source.geometry },
    };
    source.transport.refs.add(id);
    this.connections.set(id, entry);
    this.emit(entry);
    try {
      this.assertOpen(entry);
      await this.openShell(entry);
      this.assertOpen(entry);
      this.status(entry, 'ready');
      return { ...entry.info };
    } catch (error) {
      const message = this.safeError(entry.transport, error);
      if (!entry.ended && entry.info.status !== 'disconnected') this.status(entry, 'failed', message);
      this.cleanupConnection(entry);
      throw new Error(message);
    }
  }

  syncSessionName(sessionId: string, name: string): void {
    for (const entry of this.connections.values()) {
      if (entry.info.sessionId === sessionId && entry.info.name !== name) {
        entry.info = { ...entry.info, name };
        this.emit(entry);
      }
    }
  }

  disconnect(id: string): void {
    const entry = this.connections.get(id);
    if (!entry || entry.ended) return;
    this.status(entry, 'closing');
    entry.fail?.(new Error('Connection closed'));
    this.cleanupConnection(entry);
    this.status(entry, 'disconnected');
  }
  write(id: string, data: string | Buffer): void {
    const entry = this.connections.get(id);
    if (!entry || entry.info.status !== 'ready' || !entry.shell || entry.shell.destroyed) return;
    if (!entry.zmodem?.intercept(data)) entry.shell.write(data);
  }
  writeBinary(id: string, data: unknown): void {
    // xterm encodes classic mouse reports as ESC [ M followed by three single bytes.
    if (typeof data !== 'string' || data.length !== 6 || !/^\x1b\[M[\x20-\xff][\x21-\xff]{2}$/.test(data)) return;
    this.write(id, Buffer.from(data, 'latin1'));
  }
  resize(id: string, cols: number, rows: number): void {
    const entry = this.connections.get(id);
    if (!entry || entry.ended || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 1000) return;
    entry.geometry = { cols, rows };
    if (!entry.shell || entry.shell.destroyed || (entry.appliedGeometry?.cols === cols && entry.appliedGeometry.rows === rows)) return;
    entry.shell.setWindow(rows, cols, 0, 0);
    entry.appliedGeometry = { cols, rows };
  }
  async getSFTP(id: string): Promise<SFTPWrapper> {
    const entry = this.connections.get(id);
    if (!entry || entry.ended || entry.transport.closed || entry.info.status !== 'ready') throw new Error('SSH not connected');
    if (!entry.sftp) {
      const pending = new Promise<SFTPWrapper>((resolve, reject) => {
        const closed = () => reject(new Error('SSH disconnected while opening SFTP'));
        entry.transport.client.once('close', closed);
        entry.transport.client.sftp((error, sftp) => {
          entry.transport.client.removeListener('close', closed);
          if (error) { reject(new Error('Unable to open SFTP channel')); return; }
          if (entry.ended || entry.transport.closed) { sftp.end(); reject(new Error('SSH not connected')); return; }
          sftp.on('error', () => {});
          sftp.once('close', () => { entry.sftp = undefined; });
          resolve(sftp);
        });
      });
      entry.sftp = pending;
      void pending.catch(() => { if (entry.sftp === pending) entry.sftp = undefined; });
    }
    return entry.sftp;
  }
  list(): ConnectionInfo[] { return [...this.connections.values()].map(entry => ({ ...entry.info })); }
  /** Host-key identity remains stable across tabs, DNS aliases and reconnects. */
  endpointIdentity(id: string): string {
    const entry = this.connections.get(id);
    if (!entry?.transport.endpoint) throw new Error('SSH server identity is unavailable');
    return entry.transport.endpoint;
  }
  getLog(id: string): string { return this.connections.get(id)?.log ?? ''; }
  dispose(): void { for (const id of this.connections.keys()) this.disconnect(id); }

  private validate(session: Session): Session | undefined {
    const seen = new Set([session.id]);
    let current = session, jump: Session | undefined;
    while (current.jumpSessionId) {
      if (seen.has(current.jumpSessionId)) throw new Error('Jump host cycle is not allowed');
      seen.add(current.jumpSessionId);
      const next = this.hooks.resolveSession(current.jumpSessionId);
      if (!next) throw new Error('Jump host session does not exist');
      if (jump) throw new Error('Only a single jump host is supported');
      jump = next; current = next;
    }
    for (const target of [session, ...(jump ? [jump] : [])]) {
      if (!target.host || !target.username || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) throw new Error('Invalid SSH host, username or port');
      if (!Number.isFinite(target.keepalive) || target.keepalive < 0 || target.keepalive > 86400) throw new Error('Invalid keepalive interval');
    }
    for (const rule of session.tunnels) if (!['local', 'remote'].includes(rule.kind) || !rule.targetHost || !Number.isInteger(rule.bindPort) || rule.bindPort < 1 || rule.bindPort > 65535 || !Number.isInteger(rule.targetPort) || rule.targetPort < 1 || rule.targetPort > 65535) throw new Error('Invalid tunnel rule');
    return jump;
  }

  private async openTransport(entry: ActiveConnection, client: SSHClient, session: Session, credentials: Credentials, sock?: ClientChannel): Promise<void> {
    this.assertOpen(entry);
    const transport = entry.transport;
    const config: ConnectConfig = {
      host: session.host, port: session.port, username: session.username, sock,
      readyTimeout: 30000, keepaliveInterval: session.keepalive * 1000, keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: (key: Buffer, verify: (accepted: boolean) => void) => {
        const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
        void this.hooks.confirmHost({ host: session.host, port: session.port, fingerprint }).then(accepted => {
          if (accepted && client === transport.client) transport.endpoint = fingerprint;
          if (accepted && !entry.ended && !transport.closed) this.status(entry, 'authenticating');
          verify(accepted && !entry.ended && !transport.closed);
        }).catch(() => verify(false));
      },
    };
    if (session.auth === 'key') {
      if (session.savedKeyId) {
        if (!this.hooks.resolveSavedKey) throw new Error('Saved SSH key is unavailable');
        let saved: { privateKey: string; passphrase?: string };
        try {
          saved = await this.hooks.resolveSavedKey(session.savedKeyId);
          if (!saved || typeof saved.privateKey !== 'string' || !saved.privateKey || Buffer.byteLength(saved.privateKey) > 1024 * 1024
            || (saved.passphrase !== undefined && (typeof saved.passphrase !== 'string' || saved.passphrase.length > 65536))) throw new Error();
        } catch { throw new Error('Unable to load saved SSH key'); }
        this.assertOpen(entry);
        config.privateKey = saved.privateKey;
        config.passphrase = credentials.passphrase ?? saved.passphrase;
        transport.secrets.add(saved.privateKey);
        if (config.passphrase) transport.secrets.add(config.passphrase);
      } else {
        if (!session.privateKeyPath) throw new Error('Select a private key file');
        try { config.privateKey = await readFile(session.privateKeyPath); } catch { throw new Error('Unable to read private key file'); }
        config.passphrase = credentials.passphrase;
      }
      config.authHandler = ['publickey', 'keyboard-interactive'];
    } else if (session.auth === 'agent') {
      if (!process.env.SSH_AUTH_SOCK) throw new Error('SSH agent is unavailable (SSH_AUTH_SOCK is not set)');
      config.agent = process.env.SSH_AUTH_SOCK;
      config.authHandler = ['agent', 'keyboard-interactive'];
    } else {
      config.password = credentials.password;
      config.authHandler = credentials.password === undefined ? ['keyboard-interactive'] : ['password', 'keyboard-interactive'];
    }
    this.assertOpen(entry);
    client.on('keyboard-interactive', (name, instructions, _lang, prompts, finish) => {
      void this.hooks.promptAuth({ name, instructions, prompts: prompts.map(prompt => ({ prompt: prompt.prompt, echo: prompt.echo ?? false })) }).then(answers => {
        if (!answers || answers.length !== prompts.length || entry.ended || transport.closed) { finish([]); this.failTransport(transport, new Error('Authentication cancelled')); return; }
        for (const answer of answers) if (answer) transport.secrets.add(answer);
        finish(answers);
      }).catch(() => { finish([]); this.failTransport(transport, new Error('Authentication cancelled')); });
    });
    await new Promise<void>((resolve, reject) => {
      let authenticated = false;
      const fail = (error: Error) => { if (!authenticated) reject(error); else this.failTransport(transport, error); };
      entry.fail = reject;
      client.on('error', fail);
      client.on('close', () => {
        if (!authenticated) reject(new Error('SSH connection closed before authentication'));
        else if (!transport.closed) this.failTransport(transport, new Error('SSH connection closed'));
      });
      client.once('ready', () => { authenticated = true; if (entry.fail === reject) entry.fail = undefined; resolve(); });
      try { client.connect(config); } catch (error) { reject(error); }
    });
  }

  private openShell(entry: ActiveConnection): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        entry.transport.client.removeListener('close', closed);
        if (entry.fail === fail) entry.fail = undefined;
        if (error) reject(error); else resolve();
      };
      const closed = () => done(new Error('SSH closed while opening terminal'));
      const fail = (error: Error) => done(error);
      entry.fail = fail;
      entry.transport.client.once('close', closed);
      const requested = { ...entry.geometry };
      entry.transport.client.shell({ term: 'xterm-256color', ...requested }, (error, shell) => {
        if (error) { done(new Error('Unable to open SSH terminal')); return; }
        if (settled || entry.ended || entry.transport.closed) { shell.destroy(); done(new Error('Connection closed')); return; }
        entry.shell = shell;
        entry.appliedGeometry = requested;
        this.resize(entry.info.id, entry.geometry.cols, entry.geometry.rows);
        const decoder = new StringDecoder('utf8');
        const stderrDecoder = new StringDecoder('utf8');
        const output = (data: string) => {
          if (!data) return;
          entry.log = (entry.log + data).slice(-MAX_LOG);
          this.hooks.emit({ type: 'terminal', connectionId: entry.info.id, data });
        };
        const display = (data: Buffer) => output(decoder.write(data));
        if (this.hooks.zmodem) {
          entry.zmodem = new ZmodemChannel(shell, shell, this.hooks.zmodem, entry.info.name, display);
        } else shell.on('data', display);
        shell.stderr.on('data', (data: Buffer) => output(stderrDecoder.write(data)));
        shell.stderr.on('error', () => {});
        shell.on('error', () => { output('\r\n[Terminal channel closed]\r\n'); });
        shell.once('close', () => { output(decoder.end()); output(stderrDecoder.end()); if (entry.shell === shell) entry.shell = undefined; });
        done();
      });
    });
  }

  private async openTunnels(entry: ActiveConnection, rules: TunnelRule[]): Promise<void> {
    const transport = entry.transport;
    const remoteRules = new Map<number, TunnelRule>();
    transport.client.on('tcp connection', (info, accept, reject) => {
      const rule = remoteRules.get(info.destPort);
      if (!rule || info.destIP !== '127.0.0.1' || transport.closed) { reject(); return; }
      const socket = net.connect(rule.targetPort, rule.targetHost);
      transport.sockets.add(socket);
      socket.on('close', () => transport.sockets.delete(socket));
      let channel: ClientChannel | undefined;
      socket.once('connect', () => {
        if (transport.closed) { socket.destroy(); reject(); return; }
        channel = accept(); this.track(transport, channel);
        this.pipe(socket, channel);
      });
      socket.on('error', () => { if (channel) channel.destroy(); else reject(); });
    });
    for (const rule of rules) {
      this.assertOpen(entry);
      if (rule.kind === 'remote') {
        await new Promise<void>((resolve, reject) => transport.client.forwardIn('127.0.0.1', rule.bindPort, (error, port) => {
          if (error) reject(new Error('Remote tunnel could not bind loopback port'));
          else { remoteRules.set(port, rule); resolve(); }
        }));
      } else {
        const server = net.createServer(socket => {
          transport.sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => transport.sockets.delete(socket));
          transport.client.forwardOut('127.0.0.1', socket.localPort ?? 0, rule.targetHost, rule.targetPort, (error, stream) => {
            if (error || transport.closed) { stream?.destroy(); socket.destroy(); return; }
            this.track(transport, stream); this.pipe(socket, stream);
          });
        });
        transport.servers.add(server);
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(rule.bindPort, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
        });
        server.on('error', () => this.failTransport(transport, new Error('Local tunnel failed')));
      }
    }
  }
  private pipe(socket: net.Socket, channel: ClientChannel): void {
    socket.on('error', () => channel.destroy()); channel.on('error', () => socket.destroy());
    socket.on('close', () => channel.destroy()); channel.on('close', () => socket.destroy());
    socket.pipe(channel).pipe(socket);
  }
  private detectRemoteSystem(transport: Transport, client: SSHClient, session: Session): void {
    if (transport.closed || !this.hooks.onRemoteSystem) return;
    const token = Symbol(), controller = new AbortController(), snapshot = { ...session };
    this.systemEpochs.set(session.id, token); transport.systemProbes.add(controller);
    void probeRemoteSystem(client, controller.signal).then(system => {
      if (system && !transport.closed && this.systemEpochs.get(session.id) === token) this.hooks.onRemoteSystem?.(snapshot, system);
    }).catch(() => { /* Detection and cache failures must not affect the SSH transport. */ }).finally(() => {
      transport.systemProbes.delete(controller);
      if (this.systemEpochs.get(session.id) === token) this.systemEpochs.delete(session.id);
    });
  }
  private track(transport: Transport, channel: ClientChannel): void {
    transport.sockets.add(channel); channel.on('error', () => {}); channel.on('close', () => transport.sockets.delete(channel));
  }
  private failTransport(transport: Transport, error: Error): void {
    if (transport.closed) return;
    const message = this.safeError(transport, error);
    const ids = [...transport.refs];
    for (const id of ids) {
      const entry = this.connections.get(id);
      if (!entry || entry.ended) continue;
      entry.ended = true;
      entry.zmodem?.close();
      entry.shell?.destroy();
      const pendingSftp = entry.sftp; entry.sftp = undefined;
      void pendingSftp?.then(sftp => sftp.end()).catch(() => {});
      this.status(entry, 'failed', message);
      entry.fail?.(error);
    }
    transport.refs.clear();
    this.closeTransport(transport);
  }
  private cleanupConnection(entry: ActiveConnection): void {
    if (entry.ended) return;
    entry.ended = true;
    entry.zmodem?.close();
    entry.shell?.destroy();
    const pendingSftp = entry.sftp; entry.sftp = undefined;
    void pendingSftp?.then(sftp => sftp.end()).catch(() => {});
    entry.transport.refs.delete(entry.info.id);
    if (entry.transport.refs.size === 0) this.closeTransport(entry.transport);
  }
  private closeTransport(transport: Transport): void {
    if (transport.closed) return;
    transport.closed = true;
    for (const controller of transport.systemProbes) controller.abort();
    transport.systemProbes.clear();
    for (const server of transport.servers) server.close();
    for (const socket of transport.sockets) socket.destroy();
    transport.client.end(); transport.jump?.end();
    // destroy also stops handshakes that have not reached a connected state.
    transport.client.destroy(); transport.jump?.destroy();
    transport.secrets.clear();
  }
  private assertOpen(entry: ActiveConnection): void { if (entry.ended || entry.transport.closed) throw new Error('Connection closed'); }
  private safeError(transport: Transport, error: unknown): string {
    let message = error instanceof Error ? error.message : 'SSH operation failed';
    for (const secret of transport.secrets) message = message.split(secret).join('[redacted]');
    return message.slice(0, 500);
  }
  private status(entry: ActiveConnection, status: ConnectionInfo['status'], error?: string): void {
    entry.info = { ...entry.info, status, error }; this.emit(entry);
  }
  private emit(entry: ActiveConnection): void { this.hooks.emit({ type: 'connection', connection: { ...entry.info } }); }
}
