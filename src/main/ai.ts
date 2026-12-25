import { core } from './core';
import type { AIReply, AIRequest } from '../shared/ai';
import type { AIStore } from './ai-store';

const MAX_BODY = 512 * 1024;
class AIError extends Error {}
interface Pending { controller: AbortController }

export class AIService {
  private pending = new Map<string, Pending>();
  private disposed = false;
  private fetcher: typeof fetch;
  private timeoutMs: number;
  constructor(private store: AIStore, options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {
    this.fetcher = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 90000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new Error('AI 超时设置无效');
  }

  async ask(input: AIRequest): Promise<AIReply> {
    if (this.disposed) throw new AIError('AI 面板已关闭，请重新打开');
    const config = this.store.read();
    const secret = config.provider === 'compatible' ? this.store.getSecret() : undefined;
    const body = core('aiRequest', { input, config, available: !!secret, duplicate: this.pending.has(input?.id), pending: this.pending.size });
    const request = { ...input };
    const controller = new AbortController();
    this.pending.set(request.id, { controller });
    let onAbort: () => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(new AIError('AI 请求超时，请重试')), this.timeoutMs);
    const operation = async () => {
      const response = await this.fetcher(`${config.baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
        body: JSON.stringify(body)
      });
      controller.signal.throwIfAborted();
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) throw new AIError('AI 服务认证失败，请检查 API 密钥');
        throw new AIError('AI 服务请求失败，请检查服务地址和模型配置');
      }
      const text = await this.readBody(response, controller.signal);
      controller.signal.throwIfAborted();
      let data: unknown;
      try { data = JSON.parse(text); } catch { throw new AIError('AI 服务返回格式无效'); }
      let content: string;
      try { content = core<string>('aiReply', data); }
      catch (error) { throw new AIError((error as Error).message); }
      if (secret && content.includes(secret)) throw new AIError('AI 回答包含 API 密钥，已阻止显示，请检查服务后重试');
      return { id: request.id, text: content };
    };
    try { return await Promise.race([operation(), cancelled]); }
    catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (error instanceof AIError) throw error;
      throw new AIError('AI 网络请求失败，请检查网络和服务地址');
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      this.pending.delete(request.id);
    }
  }

  private async readBody(response: Response, signal: AbortSignal): Promise<string> {
    if (Number(response.headers.get('content-length')) > MAX_BODY) {
      void response.body?.cancel().catch(() => {});
      throw new AIError('AI 响应超过 512 KiB 限制');
    }
    if (!response.body) throw new AIError('AI 服务返回了空回答');
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > MAX_BODY) { cancel(); throw new AIError('AI 响应超过 512 KiB 限制'); }
        chunks.push(chunk.value);
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
  }

  cancel(id: string): void { this.pending.get(id)?.controller.abort(new AIError('AI 请求已取消')); }
  dispose(): void {
    this.disposed = true;
    for (const { controller } of this.pending.values()) controller.abort(new AIError('AI 请求已取消'));
  }
}
