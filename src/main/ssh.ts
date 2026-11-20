import ssh2, { type Client as SSHClient, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
const { Client } = ssh2;
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import type { AppEvent, AuthPrompt, ConnectionInfo, Credentials, HostKeyRequest, Session, TunnelRule } from '../shared/types';
import type { RemoteSystem } from '../shared/remote-system';
import { probeRemoteSystem } from './remote-system';

interface Hooks {
  emit(event: AppEvent): void;
  confirmHost(request: HostKeyRequest): Promise<boolean>;
  promptAuth(prompt: AuthPrompt): Promise<string[] | null>;
  resolveSession(id: string): Session | undefined;
  getCredentials(sessionId: string): Credentials | undefined;
  resolveSavedKey?(id: string): Promise<{ privateKey: string; passphrase?: string }>;
  onRemoteSystem?(session: Session, system: RemoteSystem): void;
}
interface ActiveConnection {
  info: ConnectionInfo;
  client: SSHClient;
  jump?: SSHClient;
  shell?: ClientChannel;
  sftp?: Promise<SFTPWrapper>;
  servers: Set<net.Server>;
  sockets: Set<net.Socket | ClientChannel>;
  log: string;
  ended: boolean;
  secrets: Set<string>;
  endpoint?: string;
  geometry: { cols: number; rows: number };
  appliedGeometry?: { cols: number; rows: number };
  fail?: (error: Error) => void;
  systemProbes: Set<AbortController>;
}
const MAX_LOG = 2 * 1024 * 1024;

/** Owns transports independently of shell channels, so exiting a shell preserves SFTP. */
export class SSHService {
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly systemEpochs = new Map<string, symbol>();
  constructor(private readonly hooks: Hooks) {}

  async connect(session: Session, credentials: Credentials = {}, jumpCredentialsOverride?: Credentials): Promise<ConnectionInfo> {
    const entry: ActiveConnection = {
      info: { id: randomUUID(), sessionId: session.id, name: session.name, host: session.host, username: session.username, status: 'connecting', startedAt: Date.now() },
      client: new Client(), servers: new Set(), sockets: new Set(), log: '', ended: false, secrets: new Set(), systemProbes: new Set(), geometry: { cols: 100, rows: 30 },
    };
    // Attach an error handler immediately, including during asynchronous key loading.
    entry.client.on('error', () => {});
    this.connections.set(entry.info.id, entry);
    this.emit(entry);
    for (const value of [credentials.password, credentials.passphrase]) if (value) entry.secrets.add(value);
    try {
      const jump = this.validate(session);
      if (jump) {
        const jumpCredentials = jumpCredentialsOverride ?? (jump.auth === 'key' && jump.savedKeyId ? {} : this.hooks.getCredentials(jump.id)) ?? {};
        for (const value of [jumpCredentials.password, jumpCredentials.passphrase]) if (value) entry.secrets.add(value);
        entry.jump = new Client(); entry.jump.on('error', () => {});
        await this.openTransport(entry, entry.jump, jump, jumpCredentials);
        const socket = await new Promise<ClientChannel>((resolve, reject) => entry.jump!.forwardOut('127.0.0.1', 0, session.host, session.port, (error, stream) => error ? reject(error) : resolve(stream)));
        this.track(entry, socket);
        await this.openTransport(entry, entry.client, session, credentials, socket);
      } else await this.openTransport(entry, entry.client, session, credentials);
      this.assertOpen(entry);
      await this.openShell(entry);
      await this.openTunnels(entry, session.tunnels);
      this.assertOpen(entry);
      this.status(entry, 'ready');
      this.detectRemoteSystem(entry, entry.client, session);
      if (jump && entry.jump) this.detectRemoteSystem(entry, entry.jump, jump);
      return { ...entry.info };
    } catch (error) {
      const message = this.safeError(entry, error);
      if (entry.info.status !== 'disconnected') this.status(entry, 'failed', message);
      this.cleanup(entry);
      throw new Error(message);
    }
  }

  disconnect(id: string): void {
    const entry = this.connections.get(id);
    if (!entry || entry.ended) return;
    this.status(entry, 'closing');
    entry.fail?.(new Error('Connection closed'));
    this.cleanup(entry);
    this.status(entry, 'disconnected');
  }
  write(id: string, data: string | Buffer): void {
    const entry = this.connections.get(id);
    if (!entry || entry.info.status !== 'ready' || !entry.shell || entry.shell.destroyed) return;
    entry.shell.write(data);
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
    if (!entry || entry.ended || entry.info.status !== 'ready') throw new Error('SSH not connected');
    if (!entry.sftp) {
      const pending = new Promise<SFTPWrapper>((resolve, reject) => {
        const closed = () => reject(new Error('SSH disconnected while opening SFTP'));
        entry.client.once('close', closed);
        entry.client.sftp((error, sftp) => {
          entry.client.removeListener('close', closed);
          if (error) { reject(new Error('Unable to open SFTP channel')); return; }
          if (entry.ended) { sftp.end(); reject(new Error('SSH not connected')); return; }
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
    if (!entry?.endpoint) throw new Error('SSH server identity is unavailable');
    return entry.endpoint;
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
    const config: ConnectConfig = {
      host: session.host, port: session.port, username: session.username, sock,
      readyTimeout: 30000, keepaliveInterval: session.keepalive * 1000, keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: (key: Buffer, verify: (accepted: boolean) => void) => {
        const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
        void this.hooks.confirmHost({ host: session.host, port: session.port, fingerprint }).then(accepted => {
          if (accepted && client === entry.client) entry.endpoint = fingerprint;
          if (accepted && !entry.ended) this.status(entry, 'authenticating');
          verify(accepted && !entry.ended);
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
        entry.secrets.add(saved.privateKey);
        if (config.passphrase) entry.secrets.add(config.passphrase);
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
        if (!answers || answers.length !== prompts.length || entry.ended) { finish([]); this.transportFailed(entry, new Error('Authentication cancelled')); return; }
        for (const answer of answers) if (answer) entry.secrets.add(answer);
        finish(answers);
      }).catch(() => { finish([]); this.transportFailed(entry, new Error('Authentication cancelled')); });
    });
    await new Promise<void>((resolve, reject) => {
      let authenticated = false;
      const fail = (error: Error) => { if (!authenticated) reject(error); else this.transportFailed(entry, error); };
      entry.fail = reject;
      client.on('error', fail);
      client.on('close', () => {
        if (!authenticated) reject(new Error('SSH connection closed before authentication'));
        else if (!entry.ended) this.transportFailed(entry, new Error('SSH connection closed'));
      });
      client.once('ready', () => { authenticated = true; resolve(); });
      try { client.connect(config); } catch (error) { reject(error); }
    });
  }

  private openShell(entry: ActiveConnection): Promise<void> {
    return new Promise((resolve, reject) => {
      const closed = () => reject(new Error('SSH closed while opening terminal'));
      entry.client.once('close', closed);
      const requested = { ...entry.geometry };
      entry.client.shell({ term: 'xterm-256color', ...requested }, (error, shell) => {
        entry.client.removeListener('close', closed);
        if (error) { reject(new Error('Unable to open SSH terminal')); return; }
        if (entry.ended) { shell.destroy(); reject(new Error('Connection closed')); return; }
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
        shell.on('data', (data: Buffer) => output(decoder.write(data)));
        shell.stderr.on('data', (data: Buffer) => output(stderrDecoder.write(data)));
        shell.stderr.on('error', () => {});
        shell.on('error', () => { output('\r\n[Terminal channel closed]\r\n'); });
        shell.once('close', () => { output(decoder.end()); output(stderrDecoder.end()); if (entry.shell === shell) entry.shell = undefined; });
        resolve();
      });
    });
  }

  private async openTunnels(entry: ActiveConnection, rules: TunnelRule[]): Promise<void> {
    const remoteRules = new Map<number, TunnelRule>();
    entry.client.on('tcp connection', (info, accept, reject) => {
      const rule = remoteRules.get(info.destPort);
      if (!rule || info.destIP !== '127.0.0.1' || entry.ended) { reject(); return; }
      const socket = net.connect(rule.targetPort, rule.targetHost);
      entry.sockets.add(socket);
      socket.on('close', () => entry.sockets.delete(socket));
      let channel: ClientChannel | undefined;
      socket.once('connect', () => {
        if (entry.ended) { socket.destroy(); reject(); return; }
        channel = accept(); this.track(entry, channel);
        this.pipe(socket, channel);
      });
      socket.on('error', () => { if (channel) channel.destroy(); else reject(); });
    });
    for (const rule of rules) {
      this.assertOpen(entry);
      if (rule.kind === 'remote') {
        await new Promise<void>((resolve, reject) => entry.client.forwardIn('127.0.0.1', rule.bindPort, (error, port) => {
          if (error) reject(new Error('Remote tunnel could not bind loopback port'));
          else { remoteRules.set(port, rule); resolve(); }
        }));
      } else {
        const server = net.createServer(socket => {
          entry.sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => entry.sockets.delete(socket));
          entry.client.forwardOut('127.0.0.1', socket.localPort ?? 0, rule.targetHost, rule.targetPort, (error, stream) => {
            if (error || entry.ended) { stream?.destroy(); socket.destroy(); return; }
            this.track(entry, stream); this.pipe(socket, stream);
          });
        });
        entry.servers.add(server);
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(rule.bindPort, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
        });
        server.on('error', () => this.transportFailed(entry, new Error('Local tunnel failed')));
      }
    }
  }
  private pipe(socket: net.Socket, channel: ClientChannel): void {
    socket.on('error', () => channel.destroy()); channel.on('error', () => socket.destroy());
    socket.on('close', () => channel.destroy()); channel.on('close', () => socket.destroy());
    socket.pipe(channel).pipe(socket);
  }
  private detectRemoteSystem(entry: ActiveConnection, client: SSHClient, session: Session): void {
    if (entry.ended || !this.hooks.onRemoteSystem) return;
    const token = Symbol(), controller = new AbortController(), snapshot = { ...session };
    this.systemEpochs.set(session.id, token); entry.systemProbes.add(controller);
    void probeRemoteSystem(client, controller.signal).then(system => {
      if (system && !entry.ended && this.systemEpochs.get(session.id) === token) this.hooks.onRemoteSystem?.(snapshot, system);
    }).catch(() => { /* Detection and cache failures must not affect the SSH transport. */ }).finally(() => {
      entry.systemProbes.delete(controller);
      if (this.systemEpochs.get(session.id) === token) this.systemEpochs.delete(session.id);
    });
  }
  private track(entry: ActiveConnection, channel: ClientChannel): void {
    entry.sockets.add(channel); channel.on('error', () => {}); channel.on('close', () => entry.sockets.delete(channel));
  }
  private transportFailed(entry: ActiveConnection, error: Error): void {
    if (entry.ended) return;
    this.status(entry, 'failed', this.safeError(entry, error));
    entry.fail?.(error);
    this.cleanup(entry);
  }
  private cleanup(entry: ActiveConnection): void {
    if (entry.ended) return;
    entry.ended = true;
    for (const controller of entry.systemProbes) controller.abort();
    entry.systemProbes.clear();
    for (const server of entry.servers) server.close();
    for (const socket of entry.sockets) socket.destroy();
    entry.shell?.destroy(); entry.client.end(); entry.jump?.end();
    // destroy also stops handshakes that have not reached a connected state.
    entry.client.destroy(); entry.jump?.destroy();
    entry.secrets.clear();
  }
  private assertOpen(entry: ActiveConnection): void { if (entry.ended) throw new Error('Connection closed'); }
  private safeError(entry: ActiveConnection, error: unknown): string {
    let message = error instanceof Error ? error.message : 'SSH operation failed';
    for (const secret of entry.secrets) message = message.split(secret).join('[redacted]');
    return message.slice(0, 500);
  }
  private status(entry: ActiveConnection, status: ConnectionInfo['status'], error?: string): void {
    entry.info = { ...entry.info, status, error }; this.emit(entry);
  }
  private emit(entry: ActiveConnection): void { this.hooks.emit({ type: 'connection', connection: { ...entry.info } }); }
}
