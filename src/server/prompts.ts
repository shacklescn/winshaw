import { randomUUID } from 'node:crypto';
import type { AuthPrompt, WebPrompt } from '../shared/types';
import { validAuthAnswers } from '../main/security';

interface PendingPrompt {
  prompt: WebPrompt;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
}

/** Coordinates interactive host-key and SSH auth prompts between Node SSH services and browser clients. */
export class PromptBroker {
  private readonly pending = new Map<string, PendingPrompt>();
  constructor(private readonly broadcast: (payload: unknown) => void) {}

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
    } else if (validAuthAnswers(value, entry.prompt.prompt.prompts.length)) {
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
