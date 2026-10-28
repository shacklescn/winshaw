import { constants, closeSync, fchmodSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import ssh2, { type ParsedKey } from 'ssh2';
import type { ImportSSHKey, SavedSSHKey } from '../shared/ssh-keys';

interface SecretCodec { encrypt(text: string): Promise<Buffer>; decrypt(buffer: Buffer): Promise<string> }
interface StoredKey extends SavedSSHKey { ciphertext: string }
interface VaultState { version: 1; keys: StoredKey[] }
interface KeyPayload {
  version: 1; id: string; algorithm: string; fingerprint: string; encrypted: boolean; createdAt: number;
  privateKey: string; passphrase?: string;
}
const MAX_KEY_BYTES = 1024 * 1024;
const MAX_VAULT_BYTES = 64 * 1024 * 1024;
const MAX_CIPHERTEXT_BYTES = 4 * 1024 * 1024;
const MAX_KEYS = 500;
const MAX_PASSPHRASE = 65536;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
const validAlgorithm = (value: unknown): value is string => typeof value === 'string' && /^(ssh-rsa|ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521))$/.test(value);
const validFingerprint = (value: unknown): value is string => typeof value === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(value);
class FileLimitError extends Error {}

function keyName(value: unknown): string {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Key 名称无效');
  const name = value.trim();
  if (!name || name.length > 120) throw new Error('Key 名称须为 1–120 个字符');
  return name;
}
function publicKey(key: StoredKey): SavedSSHKey {
  return { id: key.id, name: key.name, algorithm: key.algorithm, fingerprint: key.fingerprint, encrypted: key.encrypted, hasSavedPassphrase: key.hasSavedPassphrase, createdAt: key.createdAt };
}
function fingerprint(key: ParsedKey): string { return `SHA256:${createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=+$/, '')}`; }

async function readBoundedFile(file: string, maximum: number): Promise<Buffer> {
  // Nonblocking open lets us reject FIFOs/devices by fstat instead of hanging on open.
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Not a regular file');
    if (stat.size > maximum) throw new FileLimitError();
    const chunks: Buffer[] = []; let total = 0;
    while (true) {
      const chunk = Buffer.allocUnsafe(Math.min(65536, maximum - total + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maximum) throw new FileLimitError();
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally { await handle.close(); }
}
function utf8(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new Error('Invalid UTF-8');
  return text;
}
function atomicWrite(file: string, contents: string): void {
  const temporary = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  let fd: number | undefined, created = false;
  try {
    fd = openSync(temporary, 'wx', 0o600); created = true; fchmodSync(fd, 0o600);
    writeFileSync(fd, contents, 'utf8'); closeSync(fd); fd = undefined;
    renameSync(temporary, file);
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
    if (created) { try { rmSync(temporary, { force: true }); } catch {} }
    throw error;
  }
}

function preflight(text: string): void {
  if (Buffer.byteLength(text) > MAX_KEY_BYTES) throw new Error('私钥文件不能超过 1 MiB');
  const trimmed = text.trim();
  const block = /^-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----\r?\n([\s\S]+)\r?\n-----END \1-----$/.exec(trimmed);
  if (!block || [...trimmed.matchAll(/-----BEGIN /g)].length !== 1) throw new Error('请导入单个 OpenSSH 或 PEM 私钥文件');
  if (block[1] !== 'OPENSSH PRIVATE KEY') return;
  const encoded = block[2].replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('OpenSSH 私钥格式无效');
  const bytes = Buffer.from(encoded, 'base64'), magic = Buffer.from('openssh-key-v1\0');
  if (!bytes.subarray(0, magic.length).equals(magic)) throw new Error('OpenSSH 私钥格式无效');
  let position = magic.length;
  const string = (): Buffer => {
    if (position + 4 > bytes.length) throw new Error('OpenSSH 私钥格式无效');
    const length = bytes.readUInt32BE(position); position += 4;
    if (length > bytes.length - position) throw new Error('OpenSSH 私钥格式无效');
    const value = bytes.subarray(position, position + length); position += length; return value;
  };
  const cipher = string().toString('ascii'), kdf = string().toString('ascii'), options = string();
  if (kdf === 'bcrypt') {
    if (options.length < 8) throw new Error('OpenSSH 私钥格式无效');
    const saltLength = options.readUInt32BE(0);
    if (saltLength > options.length - 8 || saltLength + 8 !== options.length) throw new Error('OpenSSH 私钥格式无效');
    const rounds = options.readUInt32BE(4 + saltLength);
    if (rounds < 1 || rounds > 1024) throw new Error('OpenSSH 私钥 bcrypt 轮数须为 1–1024');
  } else if (kdf !== 'none' || cipher !== 'none' || options.length) throw new Error('OpenSSH 私钥加密参数无效');
  if (position + 4 > bytes.length) throw new Error('OpenSSH 私钥格式无效');
  const count = bytes.readUInt32BE(position); position += 4;
  if (count !== 1) throw new Error('每次仅支持导入一个 SSH 私钥');
  if (!string().length || !string().length) throw new Error('OpenSSH 私钥格式无效');
}
function inspectKey(text: string, passphrase?: string, allowLocked = false): { encrypted: boolean; parsed?: ParsedKey } {
  preflight(text);
  try {
    const withoutPassphrase = ssh2.utils.parseKey(text);
    const encrypted = withoutPassphrase instanceof Error && /encrypted|passphrase/i.test(withoutPassphrase.message);
    if (encrypted && !passphrase && allowLocked) return { encrypted: true };
    const parsed = encrypted && passphrase ? ssh2.utils.parseKey(text, passphrase) : withoutPassphrase;
    if (parsed instanceof Error || !parsed || !parsed.isPrivateKey() || !validAlgorithm(parsed.type)) throw new Error();
    return { encrypted, parsed };
  } catch { throw new Error('私钥无效、格式不支持或口令不正确'); }
}

export class SSHKeyStore {
  private state: VaultState = { version: 1, keys: [] };
  private initialization: Promise<void> | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private codec: SecretCodec) {}
  initialize(): Promise<void> { this.initialization ??= this.load(); return this.initialization; }
  private async load(): Promise<void> {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    let bytes: Buffer;
    try { bytes = await readBoundedFile(join(this.directory, 'ssh-keys.json'), MAX_VAULT_BYTES); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      if (error instanceof FileLimitError) throw new Error('SSH Key 库文件过大');
      throw new Error('无法读取 SSH Key 库');
    }
    try {
      const input = JSON.parse(utf8(bytes));
      if (!input || input.version !== 1 || !Array.isArray(input.keys)) throw new Error();
      if (input.keys.length > MAX_KEYS) throw new FileLimitError();
      const ids = new Set<string>(), names = new Set<string>();
      const keys: StoredKey[] = input.keys.map((key: StoredKey) => {
        if (!key || !validId(key.id) || ids.has(key.id) || !validAlgorithm(key.algorithm) || !validFingerprint(key.fingerprint)
          || typeof key.encrypted !== 'boolean' || typeof key.hasSavedPassphrase !== 'boolean' || (key.hasSavedPassphrase && !key.encrypted)
          || !Number.isSafeInteger(key.createdAt) || key.createdAt <= 0 || keyName(key.name) !== key.name || names.has(key.name)
          || typeof key.ciphertext !== 'string' || !key.ciphertext.length || key.ciphertext.length > Math.ceil(MAX_CIPHERTEXT_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(key.ciphertext)) throw new Error();
        ids.add(key.id); names.add(key.name); return { ...publicKey(key), ciphertext: key.ciphertext };
      });
      this.state = { version: 1, keys };
    } catch (error) {
      if (error instanceof FileLimitError) throw new Error('SSH Key 数量超限');
      throw new Error('SSH Key 库文件已损坏，请从备份恢复');
    }
  }
  list(): SavedSSHKey[] { return this.state.keys.map(publicKey); }
  get(id: string): SavedSSHKey | undefined { const key = this.state.keys.find(key => key.id === id); return key ? publicKey(key) : undefined; }
  private entry(id: string): StoredKey {
    if (!validId(id)) throw new Error('SSH Key ID 无效');
    const key = this.state.keys.find(key => key.id === id);
    if (!key) throw new Error('SSH Key 不存在，请重新选择');
    return key;
  }
  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const pending = this.writes.then(async () => { await this.initialize(); return operation(); });
    this.writes = pending.catch(() => {}); return pending;
  }
  private commit(keys: StoredKey[]): void {
    const next: VaultState = { version: 1, keys }, contents = JSON.stringify(next, null, 2);
    if (keys.length > MAX_KEYS) throw new Error('最多保存 500 个 SSH Key');
    if (Buffer.byteLength(contents) > MAX_VAULT_BYTES) throw new Error('SSH Key 库文件不能超过 64 MiB');
    try { atomicWrite(join(this.directory, 'ssh-keys.json'), contents); } catch { throw new Error('无法保存 SSH Key 库'); }
    this.state = next;
  }
  import(input: ImportSSHKey): Promise<SavedSSHKey> {
    const snapshot = input && typeof input === 'object' ? { ...input, source: input.source && typeof input.source === 'object' ? { ...input.source } : input.source } : input;
    return this.enqueue(async () => {
      if (!snapshot || typeof snapshot !== 'object') throw new Error('Key 导入参数无效');
      const name = keyName(snapshot.name);
      if (this.state.keys.some(key => key.name === name)) throw new Error('该 Key 名称已存在');
      if (this.state.keys.length >= MAX_KEYS) throw new Error('最多保存 500 个 SSH Key');
      if (snapshot.passphrase !== undefined && (typeof snapshot.passphrase !== 'string' || snapshot.passphrase.length > MAX_PASSPHRASE)) throw new Error('私钥口令不能超过 65536 个字符');
      if (snapshot.rememberPassphrase !== undefined && typeof snapshot.rememberPassphrase !== 'boolean') throw new Error('保存口令选项无效');
      let text: string;
      if (snapshot.source?.kind === 'text' && typeof snapshot.source.text === 'string') text = snapshot.source.text;
      else if (snapshot.source?.kind === 'file' && typeof snapshot.source.path === 'string' && isAbsolute(snapshot.source.path) && snapshot.source.path.length <= 4096 && !/[\x00-\x1f\x7f]/.test(snapshot.source.path)) {
        try { text = utf8(await readBoundedFile(snapshot.source.path, MAX_KEY_BYTES)); }
        catch (error) { if (error instanceof FileLimitError) throw new Error('私钥文件不能超过 1 MiB'); throw new Error('无法读取私钥，请选择有效的 UTF-8 私钥文件'); }
      } else throw new Error('请选择私钥文件或粘贴私钥内容');
      const inspected = inspectKey(text, snapshot.passphrase), parsed = inspected.parsed!;
      const savedPassphrase = inspected.encrypted && snapshot.rememberPassphrase === true ? snapshot.passphrase : undefined;
      const key: SavedSSHKey = { id: randomUUID(), name, algorithm: parsed.type, fingerprint: fingerprint(parsed), encrypted: inspected.encrypted, hasSavedPassphrase: savedPassphrase !== undefined, createdAt: Date.now() };
      const payload: KeyPayload = { version: 1, id: key.id, algorithm: key.algorithm, fingerprint: key.fingerprint, encrypted: key.encrypted, createdAt: key.createdAt, privateKey: text, passphrase: savedPassphrase };
      let ciphertext: string;
      try {
        const bytes = await this.codec.encrypt(JSON.stringify(payload));
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_CIPHERTEXT_BYTES) throw new Error();
        ciphertext = bytes.toString('base64');
      } catch { throw new Error('系统安全存储不可用，无法保存 SSH Key'); }
      this.commit([...this.state.keys, { ...key, ciphertext }]); return { ...key };
    });
  }
  rename(id: string, input: string): Promise<SavedSSHKey> {
    return this.enqueue(() => {
      const current = this.entry(id), name = keyName(input);
      if (this.state.keys.some(key => key.id !== id && key.name === name)) throw new Error('该 Key 名称已存在');
      const renamed = { ...current, name }; this.commit(this.state.keys.map(key => key.id === id ? renamed : key)); return publicKey(renamed);
    });
  }
  remove(id: string, assertUnused?: () => void): Promise<void> {
    return this.enqueue(() => {
      this.entry(id);
      const next = this.state.keys.filter(key => key.id !== id);
      const checked: unknown = assertUnused?.();
      if (checked && typeof (checked as PromiseLike<unknown>).then === 'function') { void Promise.resolve(checked).catch(() => {}); throw new Error('Key 引用检查必须同步完成'); }
      // No await from the reference check to durable commit: a session cannot
      // acquire the key between an earlier queue check and its actual removal.
      this.commit(next);
    });
  }
  async resolve(id: string): Promise<{ privateKey: string; passphrase?: string }> {
    await this.initialize(); const key = this.entry(id);
    try {
      const plaintext = await this.codec.decrypt(Buffer.from(key.ciphertext, 'base64'));
      if (typeof plaintext !== 'string' || Buffer.byteLength(plaintext) > MAX_CIPHERTEXT_BYTES) throw new Error();
      const payload = JSON.parse(plaintext) as KeyPayload;
      if (!payload || payload.version !== 1 || payload.id !== key.id || payload.algorithm !== key.algorithm || payload.fingerprint !== key.fingerprint || payload.encrypted !== key.encrypted || payload.createdAt !== key.createdAt
        || typeof payload.privateKey !== 'string' || (payload.passphrase !== undefined && (typeof payload.passphrase !== 'string' || payload.passphrase.length > MAX_PASSPHRASE)) || (payload.passphrase !== undefined) !== key.hasSavedPassphrase) throw new Error();
      const inspected = inspectKey(payload.privateKey, payload.passphrase, key.encrypted && !key.hasSavedPassphrase);
      if (inspected.encrypted !== key.encrypted || (inspected.parsed && (inspected.parsed.type !== key.algorithm || fingerprint(inspected.parsed) !== key.fingerprint))) throw new Error();
      return { privateKey: payload.privateKey, passphrase: payload.passphrase };
    } catch { throw new Error('无法解锁或校验 SSH Key，请检查系统安全存储或重新导入'); }
  }
  async export(id: string, destination: string): Promise<void> {
    await this.initialize(); this.entry(id);
    if (typeof destination !== 'string' || !isAbsolute(destination) || destination.length > 4096 || /[\x00-\x1f\x7f]/.test(destination)) throw new Error('导出路径无效');
    const material = await this.resolve(id);
    let file: string;
    try {
      const vault = join(realpathSync(this.directory), 'ssh-keys.json');
      const canonicalDestination = join(realpathSync(dirname(destination)), basename(destination));
      let existing: string | undefined; try { existing = realpathSync(destination); } catch {}
      if (canonicalDestination === vault || existing === vault || resolve(destination) === resolve(this.directory, 'ssh-keys.json')) throw new Error('Cannot overwrite vault');
      file = canonicalDestination;
    } catch { throw new Error('导出路径无效，不能覆盖 SSH Key 库'); }
    // Resolve directory aliases after the keychain await, then commit to that
    // canonical path synchronously so an alias cannot be swapped to the vault.
    try { atomicWrite(file, material.privateKey); } catch { throw new Error('无法导出 SSH 私钥文件'); }
  }
}
