import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AIConfig, AISaveConfig } from '../shared/ai';

interface SecretCodec {
  encrypt(text: string): Promise<Buffer>;
  decrypt(buffer: Buffer): Promise<string>;
}
interface StoredConfig { version: 1; provider: AIConfig['provider']; baseUrl: string; model: string; encryptedApiKey?: string }
const defaults: StoredConfig = { version: 1, provider: 'compatible', baseUrl: 'https://api.openai.com/v1', model: '' };
const safeText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

function normalize(input: AISaveConfig): Omit<StoredConfig, 'version' | 'encryptedApiKey'> {
  if (!input || typeof input !== 'object' || !['compatible', 'ollama'].includes(input.provider)) throw new Error('AI 服务类型无效');
  if (!safeText(input.baseUrl, 2048) || !input.baseUrl.trim() || /[?#]/.test(input.baseUrl)) throw new Error('AI 服务地址无效');
  let url: URL;
  try { url = new URL(input.baseUrl.trim()); } catch { throw new Error('AI 服务地址无效'); }
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('AI 服务地址必须使用 HTTPS 或本机 HTTP');
  if (!safeText(input.model, 256)) throw new Error('AI 模型名称无效');
  return { provider: input.provider, baseUrl: url.href.replace(/\/+$/, ''), model: input.model.trim() };
}

export class AIStore {
  private state: StoredConfig = { ...defaults };
  private secret: string | undefined;
  private initialization: Promise<void> | undefined;
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private codec: SecretCodec) {}

  initialize(): Promise<void> {
    this.initialization ??= this.load();
    return this.initialization;
  }

  private async load(): Promise<void> {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(join(this.directory, 'ai.json'), 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('AI 配置文件已损坏，请从备份恢复');
    }
    try {
      const input = raw as StoredConfig;
      if (!input || input.version !== 1 || (input.encryptedApiKey !== undefined && (typeof input.encryptedApiKey !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.encryptedApiKey) || input.encryptedApiKey.length > 65536))) throw new Error();
      this.state = { version: 1, ...normalize(input), encryptedApiKey: input.encryptedApiKey };
    } catch { throw new Error('AI 配置文件已损坏，请从备份恢复'); }
    if (this.state.encryptedApiKey) {
      try {
        const secret = await this.codec.decrypt(Buffer.from(this.state.encryptedApiKey, 'base64'));
        if (safeText(secret, 8192) && secret.trim()) this.secret = secret;
      } catch { /* Preserve encrypted material when the system keychain is unavailable. */ }
    }
  }

  read(): AIConfig {
    const { provider, baseUrl, model } = this.state;
    return { provider, baseUrl, model, hasApiKey: Boolean(this.state.encryptedApiKey) };
  }

  getSecret(): string | undefined { return this.secret; }

  save(input: AISaveConfig): Promise<AIConfig> {
    // Capture caller-owned data before waiting for earlier saves.
    const snapshot = input && typeof input === 'object' ? { ...input } : input;
    const operation = this.writes.then(() => this.saveConfig(snapshot));
    this.writes = operation.catch(() => {});
    return operation;
  }

  private async saveConfig(input: AISaveConfig): Promise<AIConfig> {
    await this.initialize();
    const config = normalize(input);
    if (input.apiKey !== undefined && !safeText(input.apiKey, 8192)) throw new Error('API 密钥无效');
    if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') throw new Error('移除 API 密钥选项无效');
    const replacement = input.apiKey?.trim() || undefined;
    if (replacement && input.clearApiKey) throw new Error('请指定新密钥或移除密钥');
    const destinationChanged = config.provider !== this.state.provider || config.baseUrl !== this.state.baseUrl;
    if (destinationChanged && this.state.encryptedApiKey && !replacement && !input.clearApiKey) throw new Error('更换服务地址或类型时，请提供新密钥或移除已有密钥');
    let encryptedApiKey = this.state.encryptedApiKey;
    let secret = this.secret;
    if (input.clearApiKey) { encryptedApiKey = undefined; secret = undefined; }
    if (replacement) {
      try {
        const encrypted = await this.codec.encrypt(replacement);
        if (!Buffer.isBuffer(encrypted) || !encrypted.length || encrypted.length > 49152) throw new Error();
        encryptedApiKey = encrypted.toString('base64'); secret = replacement;
      } catch { throw new Error('系统安全存储不可用，无法保存 API 密钥'); }
    }
    const next: StoredConfig = { version: 1, ...config, encryptedApiKey };
    const file = join(this.directory, 'ai.json');
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      try { rmSync(temporary, { force: true }); } catch { /* Retain the original error category. */ }
      throw new Error('无法保存 AI 配置');
    }
    this.state = next; this.secret = secret;
    return this.read();
  }
}
