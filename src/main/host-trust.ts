import { core } from './core';
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import type { HostKeyRequest } from '../shared/types';
import type { Store } from './store';

/** Confirms a host identity before SSH credentials are sent. */
export async function confirmHostKey(store: Pick<Store, 'knownHosts' | 'trustHost'>, request: HostKeyRequest,
  ask: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>): Promise<boolean> {
  const key = `${request.host}:${request.port}`;
  for (;;) {
    const previous = store.knownHosts()[key];
    const prompt = core<MessageBoxOptions | null>('hostPrompt', {key, previous, fingerprint:request.fingerprint});
    if (!prompt) return true;
    const answer = await ask(prompt);
    if (answer.response !== 1) return false;
    // Another connection may have updated trust while this dialog was open.
    // Ask again with the current record instead of overwriting unseen changes.
    if (store.knownHosts()[key] !== previous) continue;
    store.trustHost(key, request.fingerprint);
    return true;
  }
}
