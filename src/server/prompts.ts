import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import type { DownloadTarget, ZmodemFiles } from '../main/zmodem';
import type { AuthPrompt, WebPrompt } from '../shared/types';
import { validAuthAnswers } from '../main/security';

interface PendingPrompt {
  prompt: WebPrompt;
  files?: Map<string, string>;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
}

/** Coordinates interactive host-key and SSH auth prompts between Node SSH services and browser clients. */
export class PromptBroker implements ZmodemFiles {
  private readonly pending = new Map<string, PendingPrompt>();
  constructor(private readonly broadcast: (payload: unknown) => void, private readonly uploadsDir: string) {}

  list(): WebPrompt[] {
    return [...this.pending.values()].map(item => item.prompt);
  }

  askHostKey(options: { type?: string; title?: string; message: string; detail?: string; buttons?: string[] }): Promise<{ response: number; checkboxChecked: boolean }> {
    const id = randomUUID();
    const prompt: WebPrompt = {
      id,
      kind: 'host-key',
      title: options.title || '确认服务器身份',
      message: options.message,
      detail: options.detail || '',
      buttons: options.buttons && options.buttons.length >= 2 ? options.buttons : ['取消', '信任并连接'],
      danger: options.type === 'warning' || options.type === 'error',
    };
    return new Promise(resolve => {
      const timer = setTimeout(() => this.settle(id, { response: 0, checkboxChecked: false }), 5 * 60 * 1000);
      this.pending.set(id, { prompt, timer, resolve: value => resolve(value as { response: number; checkboxChecked: boolean }) });
      this.broadcast({ type: 'web-prompt', prompt });
    });
  }

  askAuth(promptInput: AuthPrompt): Promise<string[] | null> {
    if (promptInput.prompts.length > 16) return Promise.reject(new Error('服务器认证提示数量过多'));
    const id = randomUUID();
    const prompt: WebPrompt = {
      id,
      kind: 'auth',
      prompt: {
        name: promptInput.name.slice(0, 200),
        instructions: promptInput.instructions.slice(0, 4000),
        prompts: promptInput.prompts.map(item => ({ prompt: item.prompt.slice(0, 2000), echo: item.echo })),
      },
    };
    return new Promise(resolve => {
      const timer = setTimeout(() => this.settle(id, null), 5 * 60 * 1000);
      this.pending.set(id, { prompt, timer, resolve: value => resolve(value as string[] | null) });
      this.broadcast({ type: 'web-prompt', prompt });
    });
  }

  // The terminal owns the timeout. The same signal also clears pending UI on disconnect.
  private transfer<T>(prompt: WebPrompt, signal: AbortSignal): Promise<T | null> {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const cancel = () => this.settle(prompt.id, null);
      this.pending.set(prompt.id, {
        prompt,
        files: prompt.kind === 'zmodem-upload' ? new Map() : undefined,
        resolve: value => {
          signal.removeEventListener('abort', cancel);
          resolve(value as T | null);
        },
      });
      signal.addEventListener('abort', cancel, { once: true });
      this.broadcast({ type: 'web-prompt', prompt });
    });
  }

  async upload(session: string, signal: AbortSignal): Promise<string[]> {
    const id = randomUUID();
    const dir = path.join(this.uploadsDir, '.zmodem-' + id);
    signal.addEventListener('abort', () => void rm(dir, { recursive: true, force: true }).catch(() => {}), { once: true });
    return await this.transfer<string[]>({ id, kind: 'zmodem-upload', session }, signal) ?? [];
  }

  // The browser receives one-use handles. It cannot submit paths to the SSH sender.
  stageUpload(id: string) {
    const entry = this.pending.get(id);
    const files = entry?.files;
    if (!files) return null;
    const handle = randomUUID();
    return {
      dir: path.join(this.uploadsDir, '.zmodem-' + id, handle),
      register: (file: string) => {
        if (!this.pending.has(id)) return null;
        files.set(handle, file);
        return handle;
      }
    };
  }

  download(session: string, name: string, size: number, signal: AbortSignal) {
    return this.transfer<DownloadTarget>({ id: randomUUID(), kind: 'zmodem-download', session, name, size }, signal);
  }

  acceptDownload(id: string, res: ServerResponse): boolean {
    const prompt = this.pending.get(id)?.prompt;
    if (prompt?.kind !== 'zmodem-download') return false;
    const name = encodeURIComponent(prompt.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    // End the chunked response only after the final length and frame checks pass.
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename*=UTF-8''" + name,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    this.settle(id, { stream: res });
    return true;
  }

  respond(id: string, value: unknown): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    if (entry.prompt.kind === 'host-key') {
      const index = typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < entry.prompt.buttons.length ? value : 0;
      this.settle(id, { response: index, checkboxChecked: false });
      return;
    }
    if (value === null) {
      this.settle(id, null);
    } else if (entry.files && Array.isArray(value) && value.length && value.length === new Set(value).size) {
      const paths = value.map(handle => entry.files!.get(handle));
      if (paths.every(Boolean)) this.settle(id, paths);
    } else if (entry.prompt.kind === 'auth' && validAuthAnswers(value, entry.prompt.prompt.prompts.length)) {
      this.settle(id, value);
    }
  }

  dispose(): void {
    for (const [id, entry] of [...this.pending.entries()]) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve(entry.prompt.kind === 'host-key' ? { response: 0, checkboxChecked: false } : null);
    }
  }

  private settle(id: string, value: unknown): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    this.broadcast({ type: 'web-prompt-closed', id });
    entry.resolve(value);
  }
}
