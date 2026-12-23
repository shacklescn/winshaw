import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { Store } from '../main/store';
import { SSHService } from '../main/ssh';
import { LocalShellService } from '../main/local-shell';
import { FileService } from '../main/files';
import { TransferService } from '../main/transfers';
import { AIStore } from '../main/ai-store';
import { AIService } from '../main/ai';
import { SSHKeyStore } from '../main/key-store';
import { confirmHostKey } from '../main/host-trust';
import type { AppEvent, Credentials, ExportSessionSelection, Session } from '../shared/types';
import { createSecretCodec } from './crypto';
import { PromptBroker } from './prompts';
import { WebSocketHub } from './ws';

export interface WebServerOptions {
  host?: string;
  port?: number;
  dataDir: string;
  localDir?: string;
  staticDir: string;
  password?: string;
  secretKey?: string;
  version?: string;
}

export interface RunningWebServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close(): Promise<void>;
}

const MAX_RPC_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_KEY_UPLOAD_BYTES = 1024 * 1024;
const REPLAY_LOG_CHARS = 256 * 1024;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UPLOAD_RETENTION_MS = 24 * 60 * 60 * 1000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function readPackageVersion(): string {
  const baseDir = typeof __dirname === 'string' ? __dirname : process.cwd();
  for (const candidate of [path.resolve(process.cwd(), 'package.json'), path.resolve(baseDir, '../../package.json')]) {
    try {
      if (existsSync(candidate)) {
        const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
        if (typeof parsed.version === 'string') return parsed.version;
      }
    } catch { /* Try next path. */ }
  }
  return '0.4.6';
}

function validateCredentials(value: unknown): Credentials | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new Error('认证资料无效');
  const c = value as Credentials;
  if ((c.password !== undefined && (typeof c.password !== 'string' || c.password.length > 65536))
    || (c.passphrase !== undefined && (typeof c.passphrase !== 'string' || c.passphrase.length > 65536))) {
    throw new Error('认证资料无效');
  }
  return { password: c.password, passphrase: c.passphrase, remember: c.remember === true };
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

function safeEqualPassword(expected: string, actual: string): boolean {
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(actual).digest();
  return timingSafeEqual(a, b);
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return Boolean(host) && parsed.host === host;
  } catch {
    return false;
  }
}

function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        req.destroy();
        reject(Object.assign(new Error('请求体超出大小限制'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks, total).toString('utf8');
        resolve(text ? JSON.parse(text) : undefined);
      } catch {
        reject(Object.assign(new Error('JSON 请求格式无效'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(Buffer.byteLength(text)),
    ...extraHeaders,
  });
  res.end(text);
}

function safeRelativeUploadPath(raw: string): string {
  const decoded = decodeURIComponent(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = decoded.split('/').filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..' || /[\x00-\x1f\x7f]/.test(part))) {
    throw Object.assign(new Error('上传文件名无效'), { statusCode: 400 });
  }
  return parts.join('/');
}

async function pruneOldUploads(uploadsDir: string): Promise<void> {
  try {
    const entries = await readdir(uploadsDir, { withFileTypes: true });
    const cutoff = Date.now() - UPLOAD_RETENTION_MS;
    for (const entry of entries) {
      const target = path.join(uploadsDir, entry.name);
      try {
        const info = await stat(target);
        if (info.mtimeMs < cutoff) await rm(target, { recursive: true, force: true });
      } catch { /* Ignore vanished staging entries. */ }
    }
  } catch { /* Staging folder may not exist yet. */ }
}

/** Creates and starts the standalone HTTP + WebSocket Winshaw server for container / browser deployment. */
export async function createWebServer(options: WebServerOptions): Promise<RunningWebServer> {
  const host = options.host ?? '0.0.0.0';
  const port = options.port ?? 3000;
  const dataDir = path.resolve(options.dataDir);
  const localDir = path.resolve(options.localDir || path.join(dataDir, 'workspace'));
  const uploadsDir = path.join(dataDir, 'uploads');
  const staticDir = path.resolve(options.staticDir);
  const password = options.password?.trim() || '';
  const version = options.version || readPackageVersion();

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(localDir, { recursive: true });
  mkdirSync(uploadsDir, { recursive: true, mode: 0o700 });
  void pruneOldUploads(uploadsDir);
  const uploadPruneTimer = setInterval(() => void pruneOldUploads(uploadsDir), 6 * 60 * 60 * 1000);
  uploadPruneTimer.unref();

  const codec = createSecretCodec(dataDir, options.secretKey);
  const store = new Store(dataDir, codec);
  await store.initializeSecrets();
  // Ensure fresh container installations start with the container workspace directory.
  if (!existsSync(store.read().settings.localPath)) store.saveSettings({ localPath: localDir });

  let aiConfigError: string | undefined;
  const aiStore = new AIStore(dataDir, codec);
  try { await aiStore.initialize(); } catch (error) { aiConfigError = error instanceof Error ? error.message : 'AI 配置不可用'; }
  let ai = new AIService(aiStore);

  let keyStoreError: string | undefined;
  const keyStore = new SSHKeyStore(dataDir, codec);
  try { await keyStore.initialize(); } catch { keyStoreError = 'SSH Key 库不可用，请检查本机配置文件后重新启动服务。'; }

  const sessions = new Map<string, number>(); // cookie sid -> expiresAt
  const failedLogins = new Map<string, { count: number; resetAt: number }>();

  const isAuthenticated = (req: IncomingMessage): boolean => {
    if (!password) return true;
    const sid = parseCookies(req.headers.cookie).winshaw_sid;
    if (!sid) return false;
    const expires = sessions.get(sid);
    if (!expires || expires < Date.now()) { sessions.delete(sid); return false; }
    return true;
  };

  let ssh!: SSHService;
  let local!: LocalShellService;
  let files!: FileService;
  let transfers!: TransferService;
  const connectionIdentities = new Map<string, string>();

  const hub = new WebSocketHub({
    authorize: req => sameOrigin(req) && isAuthenticated(req),
    onConnect: client => {
      // Replay live terminal logs and active interactive prompts so browser reloads preserve state.
      for (const conn of [...ssh.list(), ...local.list()]) {
        const log = local.has(conn.id) ? local.getLog(conn.id) : ssh.getLog(conn.id);
        if (log) client.send({ type: 'terminal', connectionId: conn.id, data: log.slice(-REPLAY_LOG_CHARS) });
      }
      for (const prompt of prompts.list()) client.send({ type: 'web-prompt', prompt });
    },
    onMessage: (_client, message) => {
      if (!message || typeof message !== 'object') return;
      const msg = message as Record<string, unknown>;
      if (msg.type === 'terminalWrite' && typeof msg.id === 'string' && typeof msg.data === 'string' && msg.data.length <= 1024 * 1024) {
        if (local.has(msg.id)) local.write(msg.id, msg.data); else ssh.write(msg.id, msg.data);
      } else if (msg.type === 'terminalWriteBinary' && typeof msg.id === 'string') {
        if (local.has(msg.id)) local.writeBinary(msg.id, msg.data); else ssh.writeBinary(msg.id, msg.data);
      } else if (msg.type === 'terminalResize' && typeof msg.id === 'string' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
        if (local.has(msg.id)) local.resize(msg.id, msg.cols, msg.rows); else ssh.resize(msg.id, msg.cols, msg.rows);
      } else if (msg.type === 'prompt-response' && typeof msg.id === 'string') {
        prompts.respond(msg.id, msg.value);
      }
    },
  });

  const emit = (event: AppEvent) => hub.broadcast(event);
  const changed = () => { const state = store.read(); emit({ type: 'state', state }); return state; };
  const prompts = new PromptBroker(payload => hub.broadcast(payload), uploadsDir);

  const assertKeyStore = () => { if (keyStoreError) throw new Error(keyStoreError); };
  const assertAIConfig = () => { if (aiConfigError) throw new Error(aiConfigError); };
  const savedKey = (id: string) => {
    assertKeyStore();
    const key = keyStore.get(id);
    if (!key) throw new Error('引用的 SSH Key 不存在，请在会话中重新选择。');
    return key;
  };

  async function prepareCredentials(session: Session, credentials: Credentials, label = '连接'): Promise<Credentials> {
    const c = { ...credentials };
    if (session.auth === 'password' && c.password === undefined) {
      const answer = await prompts.askAuth({
        name: `${label} · ${session.name}`,
        instructions: `${session.username}@${session.host}:${session.port}`,
        prompts: [{ prompt: '登录密码（仅本次使用）', echo: false }],
      });
      if (!answer) throw new Error('认证已取消');
      c.password = answer[0];
    }
    if (session.auth === 'key' && session.savedKeyId) {
      const key = savedKey(session.savedKeyId);
      if (key.encrypted && !key.hasSavedPassphrase && c.passphrase === undefined) {
        const answer = await prompts.askAuth({
          name: `解锁 SSH Key · ${session.name}`,
          instructions: `${key.name}\n${key.fingerprint}`,
          prompts: [{ prompt: '私钥口令（仅本次使用）', echo: false }],
        });
        if (!answer) throw new Error('认证已取消');
        c.passphrase = answer[0];
      }
    } else if (session.auth === 'key' && session.privateKeyPath && !c.passphrase) {
      const parsed = ssh2.utils.parseKey(await readFile(session.privateKeyPath));
      if (parsed instanceof Error && /encrypted|passphrase/i.test(parsed.message)) {
        const answer = await prompts.askAuth({
          name: `解锁私钥 · ${session.name}`,
          instructions: session.privateKeyPath,
          prompts: [{ prompt: '私钥口令', echo: false }],
        });
        if (!answer) throw new Error('认证已取消');
        c.passphrase = answer[0];
      }
    }
    return c;
  }

  ssh = new SSHService({
    zmodem: prompts,
    emit: event => {
      if (event.type === 'connection' && ['failed', 'disconnected', 'closing'].includes(event.connection.status)) {
        transfers?.failConnection(event.connection.id);
      }
      emit(event);
    },
    resolveSession: id => store.findSession(id),
    getCredentials: id => store.getCredentials(id),
    resolveSavedKey: id => { savedKey(id); return keyStore.resolve(id); },
    onRemoteSystem: (session, system) => { if (store.rememberRemoteSystem(session, system)) changed(); },
    confirmHost: request => confirmHostKey(store, request, options => prompts.askHostKey(options)),
    promptAuth: prompt => prompts.askAuth(prompt),
  });
  local = new LocalShellService(emit, { cwd: localDir, zmodem: prompts });
  files = new FileService(id => ssh.getSFTP(id), id => ssh.endpointIdentity(id));
  transfers = new TransferService(files, emit);

  const rpc: Record<string, (...args: any[]) => unknown> = {
    listSSHKeys: () => { assertKeyStore(); return keyStore.list(); },
    importSSHKey: input => { assertKeyStore(); return keyStore.import(input); },
    renameSSHKey: (id: string, name: string) => { assertKeyStore(); return keyStore.rename(id, name); },
    deleteSSHKey: (id: string) => {
      assertKeyStore();
      return keyStore.remove(id, () => {
        const used = store.read().sessions.filter(session => session.savedKeyId === id);
        if (used.length) throw new Error(`该 Key 被 ${used.length} 个会话引用，请先在这些会话中更换 Key。`);
      });
    },
    exportSSHKeyData: async (id: string) => {
      const key = savedKey(id);
      const material = await keyStore.resolve(id);
      const name = key.name.replace(/[\\/:\x00-\x1f\x7f]/g, '_');
      return { filename: `${name}.key`, content: material.privateKey };
    },
    aiConfig: () => { assertAIConfig(); return aiStore.read(); },
    saveAIConfig: async config => { assertAIConfig(); const saved = await aiStore.save(config); ai.dispose(); ai = new AIService(aiStore); return saved; },
    askAI: request => { assertAIConfig(); return ai.ask(request); },
    cancelAI: id => { if (typeof id === 'string') ai.cancel(id); },
    bootstrap: () => ({
      state: store.read(), home: localDir, platform: process.platform, version,
      connections: [...ssh.list(), ...local.list()], transfers: transfers.list(), runtime: 'web',
    }),
    saveSession: async (session: Session, credentials: unknown) => {
      const c = validateCredentials(credentials);
      if (session?.auth === 'key' && session.savedKeyId) savedKey(session.savedKeyId);
      const saved = store.saveSession(session);
      if (c && !saved.savedKeyId) await store.setCredentials(saved.id, c);
      ssh.syncSessionName(saved.id, saved.name);
      changed();
      return store.findSession(saved.id);
    },
    deleteSession: (id: string) => { store.deleteSession(id); changed(); },
    createGroup: (name: string) => { store.createGroup(name); return changed(); },
    renameGroup: (name: string, nextName: string) => { store.renameGroup(name, nextName); return changed(); },
    deleteGroup: (name: string) => { store.deleteGroup(name); return changed(); },
    saveSettings: settings => { const state = store.saveSettings(settings); emit({ type: 'state', state }); return state; },
    saveSnippets: snippets => { store.saveSnippets(snippets); return changed(); },
    saveBookmarks: bookmarks => { store.saveBookmarks(bookmarks); return changed(); },
    importSessionsText: (format: string, text: string) => {
      if (!['json', 'openssh'].includes(format) || typeof text !== 'string') throw new Error('导入格式无效');
      const result = store.importSessions(text, format as 'json' | 'openssh');
      changed();
      return result;
    },
    exportSessionsData: (selection?: ExportSessionSelection) => ({
      filename: 'winshaw-sessions.json',
      content: store.exportSessions(selection),
    }),
    exportLogData: (id: string) => ({
      filename: `winshaw-${Date.now()}.log`,
      content: local.has(id) ? local.getLog(id) : ssh.getLog(id),
    }),
    connect: async (id: string, input: unknown) => {
      const s = store.findSession(id);
      if (!s) throw new Error('会话不存在');
      let jumpCredentials: Credentials | undefined;
      try {
        if (s.jumpSessionId) {
          const jump = store.findSession(s.jumpSessionId);
          if (jump) jumpCredentials = await prepareCredentials(jump, jump.savedKeyId ? {} : store.getCredentials(jump.id) || {}, '跳板认证');
        }
        const c = await prepareCredentials(s, { ...(s.savedKeyId ? {} : store.getCredentials(id)), ...validateCredentials(input) });
        const connection = await ssh.connect(s, c, jumpCredentials);
        const identity = JSON.stringify([s.id, s.host, s.port, s.username]);
        const previous = ssh.list().filter(item => item.id !== connection.id && ['failed', 'disconnected'].includes(item.status));
        for (const old of previous) if (connectionIdentities.get(old.id) === identity) await transfers.rebindConnection(old.id, connection.id);
        connectionIdentities.set(connection.id, identity);
        store.markConnected(s.id);
        if (c.remember !== undefined && !s.savedKeyId) await store.setCredentials(id, c);
        changed();
        return connection;
      } finally { jumpCredentials = undefined; }
    },
    disconnect: (id: string) => (local.has(id) ? local.disconnect(id) : ssh.disconnect(id)),
    duplicateSSHChannel: async (id: string) => {
      if (typeof id !== 'string') throw new Error('无效的连接标识');
      const connection = await ssh.duplicateChannel(id);
      const identity = connectionIdentities.get(id);
      if (identity) connectionIdentities.set(connection.id, identity);
      return connection;
    },
    openLocalShell: () => local.open(),
    listFiles: location => files.list(location),
    mutateFile: mutation => files.mutate(mutation),
    readText: location => files.readText(location),
    writeText: document => files.writeText(document),
    enqueueTransfer: request => transfers.enqueue(request),
    controlTransfer: (id, action) => transfers.control(id, action),
    knownHosts: () => store.knownHosts(),
    forgetHost: (hostName: string) => store.forgetHost(hostName),
  };

  async function handleUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAuthenticated(req)) { sendJson(res, 401, { error: '请先登录' }); return; }
    if (req.headers['x-winshaw-client'] !== '1') { sendJson(res, 403, { error: '禁止跨站请求' }); return; }
    const batch = String(req.headers['x-upload-batch'] || '');
    const kind = String(req.headers['x-upload-kind'] || 'file');
    if (!/^[\w-]{1,64}$/.test(batch)) { sendJson(res, 400, { error: '上传批次无效' }); return; }
    let relPath: string;
    try { relPath = safeRelativeUploadPath(String(req.headers['x-upload-path'] || '')); }
    catch (error: any) { sendJson(res, error.statusCode || 400, { error: error.message }); return; }

    const staging = kind === 'zmodem' ? prompts.stageUpload(batch) : null;
    if (kind === 'zmodem' && !staging) { sendJson(res, 410, { error: '上传请求已结束' }); return; }
    if (staging && relPath.includes('/')) { sendJson(res, 400, { error: '请选择普通文件' }); return; }
    const batchDir = staging?.dir ?? path.resolve(uploadsDir, batch);
    const target = path.resolve(batchDir, relPath);
    if (!target.startsWith(batchDir + path.sep)) { sendJson(res, 400, { error: '上传路径越界' }); return; }
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });

    const limit = kind === 'key' ? MAX_KEY_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
    const mode = staging || kind === 'key' ? 0o600 : 0o644;
    let total = 0;
    const out = createWriteStream(target, { mode, flags: staging ? 'wx' : 'w' });
    try {
      await new Promise<void>((resolve, reject) => {
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > limit) {
            req.destroy();
            out.destroy();
            reject(Object.assign(new Error(kind === 'key' ? '私钥文件不能超过 1 MiB' : '单文件上传不能超过 512 MiB'), { statusCode: 413 }));
            return;
          }
          if (!out.write(chunk)) { req.pause(); out.once('drain', () => req.resume()); }
        });
        req.on('end', () => out.end(() => resolve()));
        req.on('error', reject);
        out.on('error', reject);
      });
      if (staging) {
        const handle = staging.register(target);
        if (!handle) throw Object.assign(new Error('上传请求已结束'), { statusCode: 410 });
        sendJson(res, 200, { path: handle });
      } else sendJson(res, 200, { path: target, batchDir });
    } catch (error: any) {
      await rm(target, { force: true }).catch(() => {});
      sendJson(res, error.statusCode || 500, { error: error instanceof Error ? error.message : '上传失败' });
    }
  }

  async function handleDownload(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (!isAuthenticated(req)) { sendJson(res, 401, { error: '请先登录' }); return; }
    const target = url.searchParams.get('path') || '';
    if (!target || target.includes('\0') || !path.isAbsolute(target)) { sendJson(res, 400, { error: '无效路径' }); return; }
    try {
      const info = await stat(target);
      if (!info.isFile()) { sendJson(res, 400, { error: '只能直接下载常规文件，文件夹请通过文件工作区传输。' }); return; }
      const name = path.basename(target);
      const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(info.size),
        'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      const stream = createReadStream(target);
      stream.on('error', () => { if (!res.headersSent) sendJson(res, 500, { error: '文件读取失败' }); else res.destroy(); });
      stream.pipe(res);
    } catch {
      sendJson(res, 404, { error: '文件不存在或无法读取' });
    }
  }

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    const clean = pathname === '/' ? '/index.html' : pathname;
    let decoded: string;
    try { decoded = decodeURIComponent(clean); } catch { res.writeHead(400); res.end('Bad Request'); return; }
    const file = path.resolve(staticDir, `.${decoded}`);
    if (file !== staticDir && !file.startsWith(staticDir + path.sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    try {
      const info = await stat(file);
      if (!info.isFile()) { res.writeHead(404); res.end('Not Found'); return; }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': String(info.size),
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404); res.end('Not Found');
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && url.pathname === '/healthz') {
        sendJson(res, 200, { ok: true, version });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/status') {
        sendJson(res, 200, { required: Boolean(password), authenticated: isAuthenticated(req) });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/login') {
        if (req.headers['x-winshaw-client'] !== '1') { sendJson(res, 403, { error: '禁止跨站请求' }); return; }
        if (!password) { sendJson(res, 200, { ok: true }); return; }
        const ip = req.socket.remoteAddress || 'unknown';
        const now = Date.now();
        const tracker = failedLogins.get(ip);
        if (tracker && tracker.resetAt > now && tracker.count >= 10) {
          sendJson(res, 429, { error: '尝试次数过多，请稍后再试' }); return;
        }
        const body = await readJsonBody(req, 8192) as { password?: unknown } | undefined;
        const candidate = typeof body?.password === 'string' ? body.password : '';
        if (!safeEqualPassword(password, candidate)) {
          const next = tracker && tracker.resetAt > now ? { count: tracker.count + 1, resetAt: tracker.resetAt } : { count: 1, resetAt: now + 60_000 };
          failedLogins.set(ip, next);
          sendJson(res, 401, { error: '访问密码错误' });
          return;
        }
        failedLogins.delete(ip);
        const sid = randomBytes(32).toString('hex');
        sessions.set(sid, now + SESSION_TTL_MS);
        const secure = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
        const cookie = `winshaw_sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`;
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/logout') {
        if (req.headers['x-winshaw-client'] !== '1') { sendJson(res, 403, { error: '禁止跨站请求' }); return; }
        const sid = parseCookies(req.headers.cookie).winshaw_sid;
        if (sid) sessions.delete(sid);
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'winshaw_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/upload') {
        await handleUpload(req, res);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/zmodem/download') {
        if (!isAuthenticated(req)) { sendJson(res, 401, { error: '请先登录' }); return; }
        if (!prompts.acceptDownload(url.searchParams.get('id') || '', res)) {
          sendJson(res, 410, { error: '下载请求已结束' });
        }
        return;
      }

      if (method === 'GET' && url.pathname === '/api/download') {
        await handleDownload(req, res, url);
        return;
      }

      if (method === 'POST' && url.pathname.startsWith('/api/rpc/')) {
        if (!isAuthenticated(req)) { sendJson(res, 401, { error: '请先登录' }); return; }
        if (req.headers['x-winshaw-client'] !== '1') { sendJson(res, 403, { error: '禁止跨站请求' }); return; }
        const name = url.pathname.slice('/api/rpc/'.length);
        const fn = Object.prototype.hasOwnProperty.call(rpc, name) ? rpc[name] : undefined;
        if (!fn) { sendJson(res, 404, { error: `未知接口: ${name}` }); return; }
        const raw = await readJsonBody(req, MAX_RPC_BYTES);
        const args = Array.isArray(raw) ? raw : [];
        try {
          const result = await fn(...args);
          sendJson(res, 200, { result });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }

      if (method === 'GET' || method === 'HEAD') {
        await serveStatic(res, url.pathname);
        return;
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (error: any) {
      if (!res.headersSent) sendJson(res, error?.statusCode || 500, { error: error instanceof Error ? error.message : '服务器内部错误' });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/ws') hub.handleUpgrade(req, socket, head);
    else socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

  let closed = false;
  return {
    server,
    host,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(uploadPruneTimer);
      prompts.dispose();
      ai.dispose();
      transfers.dispose();
      ssh.dispose();
      local.dispose();
      hub.closeAll();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
