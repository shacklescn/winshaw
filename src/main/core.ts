import { execute, workflow } from '../../backend/pkg/winshaw.js';

// Private boundary between the two trusted hosts and the same Rust module.
// No generic dispatch method is exposed to IPC, WebSocket or the renderer.
export type ProfileChange = 'saveSession' | 'createGroup' | 'renameGroup' | 'deleteGroup' | 'deleteSession'
  | 'markConnected' | 'rememberRemoteSystem' | 'saveSettings' | 'saveSnippets' | 'saveBookmarks';
type Operation = ProfileChange | 'load' | 'normalizeSession' | 'parseSystem' | 'parseOpenSSH' | 'importSessions'
  | 'exportSessions' | 'geometry' | 'mouse' | 'auth' | 'loadHosts' | 'trustHost' | 'hostPrompt' | 'filename'
  | 'location' | 'child' | 'control' | 'credentialPrompt' | 'unusedKey' | 'loadKeys' | 'keyName' | 'keyIndex'
  | 'keyAlgorithm' | 'createKey' | 'keyBinding' | 'schedule' | 'aiRequest' | 'aiReply' | 'aiConfig' | 'aiRotate';
type Workflow = 'openSession' | 'connect' | 'duplicate' | 'readText' | 'writeText' | 'mutate' | 'enqueue' | 'transfer';

export function core<T>(method: Operation, args: unknown): T {
  return JSON.parse(execute(method, JSON.stringify(args ?? null))) as T;
}

export { scan_header as scanHeader } from '../../backend/pkg/winshaw.js';

export async function flow<T>(method: Workflow, args: unknown, host: (op: string, input: unknown) => unknown): Promise<T> {
  const response = await workflow(method, JSON.stringify(args), async (op: string, input: string) =>
    JSON.stringify((await host(op, JSON.parse(input))) ?? null));
  return JSON.parse(response) as T;
}
export function mouseReport(data: unknown): data is string {
  return typeof data === 'string' && data.length === 6 && core<boolean>('mouse',data);
}
