import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import type { HostKeyRequest } from '../shared/types';
import type { Store } from './store';

/** Confirms a host identity before SSH credentials are sent. */
export async function confirmHostKey(store: Pick<Store, 'knownHosts' | 'trustHost'>, request: HostKeyRequest,
  ask: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>): Promise<boolean> {
  const key = `${request.host}:${request.port}`;
  for (;;) {
    const previous = store.knownHosts()[key];
    if (previous === request.fingerprint) return true;
    const answer = await ask(previous
      ? { type: 'warning', title: '主机指纹已改变', message: `${key} 的主机身份与记录不一致`, detail: `原指纹：${previous}\n当前指纹：${request.fingerprint}\n\n重装系统或重置 SSH 服务可能导致指纹变化，也可能连接到了另一台服务器。请核对后再确认。\n选择信任后将替换旧指纹并继续登录认证。`, buttons: ['取消连接', '信任新指纹并连接'], defaultId: 0, cancelId: 0, noLink: true }
      : { type: 'question', title: '确认服务器身份', message: `首次连接 ${key}`, detail: `SHA256 主机指纹：\n${request.fingerprint}\n\n请通过可信渠道核对后连接。`, buttons: ['取消', '信任并连接'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) return false;
    // Another connection may have updated trust while this dialog was open.
    // Ask again with the current record instead of overwriting unseen changes.
    if (store.knownHosts()[key] !== previous) continue;
    store.trustHost(key, request.fingerprint);
    return true;
  }
}
