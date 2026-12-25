import { readFile } from 'node:fs/promises';
import ssh2 from 'ssh2';
import type { AuthPrompt, ConnectionInfo, Credentials, Session } from '../shared/types';
import type { SavedSSHKey } from '../shared/ssh-keys';
import type { SSHService } from './ssh';
import type { Store } from './store';
import type { TransferService } from './transfers';
import { core, flow } from './core';

interface Services {
  store: Store;
  ssh: SSHService;
  transfers: TransferService;
  changed(): void;
  savedKey(id: string): SavedSSHKey;
  ask(prompt: AuthPrompt): Promise<string[] | null>;
}

function credentials(value: unknown): Credentials | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new Error('认证资料无效');
  const {password, passphrase, remember} = value as Credentials;
  for (const item of [password, passphrase]) {
    if (item !== undefined && (typeof item !== 'string' || item.length > 65536)) throw new Error('认证资料无效');
  }
  return {password, passphrase, remember: remember === true};
}

// Per workspace, so different web servers or reopened Mac windows never share handles.
export function sessionHost({ store, ssh, transfers, changed, savedKey, ask }: Services) {
  const identities = new Map<string,string>();

  async function prepare(session: Session, jump: boolean, supplied?: Credentials): Promise<Credentials> {
    const key = session.auth === 'key' && session.savedKeyId ? savedKey(session.savedKeyId) : undefined;
    const auth = { ...(key ? {} : store.getCredentials(session.id)), ...supplied };
    let lockedFile = false;
    if (session.auth === 'key' && !key && session.privateKeyPath && !auth.passphrase) {
      const parsed = ssh2.utils.parseKey(await readFile(session.privateKeyPath));
      lockedFile = parsed instanceof Error && /encrypted|passphrase/i.test(parsed.message);
    }
    const decision = core<{field:'password'|'passphrase'; prompt:AuthPrompt} | null>('credentialPrompt', {
      session, key, jump, lockedFile, password: auth.password !== undefined, phrase: auth.passphrase !== undefined
    });
    if (decision) {
      const answer = await ask(decision.prompt);
      if (!answer) throw new Error('认证已取消');
      auth[decision.field] = answer[0];
    }
    return auth;
  }

  async function connect(id: string, input: unknown): Promise<ConnectionInfo> {
    const session = store.findSession(id);
    if (!session) throw new Error('会话不存在');
    const supplied = credentials(input);
    const jump = session.jumpSessionId ? store.findSession(session.jumpSessionId) : undefined;
    let auth: Credentials, jumpAuth: Credentials | undefined, connection: ConnectionInfo;
    await flow('openSession', { session, jump, remember: supplied?.remember !== undefined }, async (op, arg) => {
      switch (op) {
        case 'jump': jumpAuth = await prepare(jump!, true); return;
        case 'target': auth = await prepare(session, false, supplied); return;
        case 'login':
          connection = await ssh.connect(session, auth, jumpAuth);
          return {id:connection.id, previous:ssh.list().map(({id,status}) => ({id,status,identity:identities.get(id)}))};
        case 'rebind': return transfers.rebindConnection(arg as string, connection.id);
        case 'identity': identities.set(connection.id, arg as string); return;
        case 'mark': store.markConnected(id); return;
        case 'credentials': return store.setCredentials(id, auth);
        case 'changed': changed(); return;
        default: throw new Error('Invalid session operation');
      }
    });
    return connection!;
  }

  async function save(session: Session, input: unknown) {
    const auth = credentials(input);
    if (session?.auth === 'key' && session.savedKeyId) savedKey(session.savedKeyId);
    const saved = store.saveSession(session);
    if (auth && !saved.savedKeyId) await store.setCredentials(saved.id, auth);
    ssh.syncSessionName(saved.id, saved.name);
    changed();
    return store.findSession(saved.id);
  }

  async function duplicate(id: string) {
    if (typeof id !== 'string') throw new Error('无效的连接标识');
    const connection = await ssh.duplicateChannel(id);
    const identity = identities.get(id);
    if (identity) identities.set(connection.id, identity);
    return connection;
  }

  function assertUnused(id: string) {
    core('unusedKey', { id, sessions:store.read().sessions });
  }
  return { connect, save, duplicate, assertUnused };
}
