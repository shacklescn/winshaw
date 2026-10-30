import test from 'node:test';
import assert from 'node:assert/strict';
import { SSHService } from '../src/main/ssh';
import type { AppEvent, Session } from '../src/shared/types';
import { startTestServer } from './helpers/ssh-server';

const sessionFor = (server: { host: string; port: number; username: string }, partial: Partial<Session> = {}): Session => ({ id: 'system-target', name: 'Fixture', group: '', ...server, auth: 'password', favorite: false, color: '', tags: [], keepalive: 10, remotePath: '/', tunnels: [], ...partial });
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean) { for (let count = 0; count < 200; count++) { if (predicate()) return; await delay(20); } assert.fail('Timed out waiting for remote system detection'); }
function service(events: AppEvent[] = [], override: Partial<ConstructorParameters<typeof SSHService>[0]> = {}) { return new SSHService({ emit: event => events.push(event), confirmHost: async () => true, promptAuth: async () => null, resolveSession: () => undefined, getCredentials: () => undefined, ...override }); }

test('remote system detection completes after ready without adding probe output to the terminal log', async t => {
  const server = await startTestServer({ exec: { stdout: 'Linux\nID=ubuntu\n', delayMs: 180 } }); t.after(() => server.close());
  const detected: unknown[] = [], events: AppEvent[] = [];
  const ssh = service(events, { onRemoteSystem: (session, system) => detected.push({ id: session.id, system }) }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  assert.equal(connection.status, 'ready'); assert.equal(detected.length, 0);
  await until(() => detected.length === 1);
  assert.deepEqual(detected, [{ id: 'system-target', system: { family: 'linux', distribution: 'ubuntu' } }]);
  assert.ok(!ssh.getLog(connection.id).includes('ID=ubuntu'));
  assert.ok(!events.some(event => event.type === 'terminal' && event.data.includes('ID=ubuntu')));
  ssh.write(connection.id, 'echo still-usable\r'); await until(() => ssh.getLog(connection.id).includes('still-usable'));
});

test('Windows fallback uses an independent exec request after an unrecognized POSIX probe', async t => {
  const server = await startTestServer({ exec: command => command.startsWith('powershell.exe ') ? { stdout: 'Win32NT\r\n' } : { stderr: 'sh unavailable', code: 127 } }); t.after(() => server.close());
  const detected: unknown[] = []; const ssh = service([], { onRemoteSystem: (_session, system) => detected.push(system) }); t.after(() => ssh.dispose());
  await ssh.connect(sessionFor(server), { password: server.password });
  await until(() => detected.length === 1);
  assert.deepEqual(detected, [{ family: 'windows' }]); assert.equal(server.execCommands.length, 2);
});

test('jump and target report their own remote systems independently', async t => {
  const jumpServer = await startTestServer({ exec: { stdout: 'FreeBSD\n' } }), targetServer = await startTestServer({ exec: { stdout: 'Linux\nID=debian\n' } });
  t.after(async () => { await targetServer.close(); await jumpServer.close(); });
  const jump = sessionFor(jumpServer, { id: 'system-jump' }), detected = new Map<string, unknown>();
  const ssh = service([], { resolveSession: id => id === jump.id ? jump : undefined, getCredentials: () => ({ password: jumpServer.password }), onRemoteSystem: (session, system) => detected.set(session.id, system) }); t.after(() => ssh.dispose());
  await ssh.connect(sessionFor(targetServer, { jumpSessionId: jump.id }), { password: targetServer.password });
  await until(() => detected.size === 2);
  assert.deepEqual(detected.get(jump.id), { family: 'freebsd' });
  assert.deepEqual(detected.get('system-target'), { family: 'linux', distribution: 'debian' });
});

test('disconnect and newer probes prevent late remote system callbacks', async t => {
  let requests = 0;
  const server = await startTestServer({ exec: () => ++requests === 1 ? { stdout: 'Linux\nID=ubuntu\n', delayMs: 250 } : { stdout: 'Darwin\n' } }); t.after(() => server.close());
  const detected: unknown[] = []; const ssh = service([], { onRemoteSystem: (_session, system) => detected.push(system) }); t.after(() => ssh.dispose());
  const first = await ssh.connect(sessionFor(server), { password: server.password }); await until(() => requests === 1);
  const second = await ssh.connect(sessionFor(server), { password: server.password });
  await until(() => detected.length === 1); await delay(300);
  assert.deepEqual(detected, [{ family: 'macos' }]);
  ssh.disconnect(first.id); ssh.disconnect(second.id);
  const slowServer = await startTestServer({ exec: { stdout: 'FreeBSD\n', delayMs: 150 } }); t.after(() => slowServer.close());
  const connection = await ssh.connect(sessionFor(slowServer, { id: 'disconnect-probe' }), { password: slowServer.password });
  await until(() => slowServer.execCommands.length === 1); ssh.disconnect(connection.id); await delay(220);
  assert.equal(detected.length, 1);
});

test('rejected, hanging and excessive probes never fail or block an interactive SSH connection', async t => {
  for (const exec of [{ reject: true }, { hang: true }, { stdout: 'Linux\nID=ubuntu\n' + 'x'.repeat(17000) }, { stderr: 'x'.repeat(17000), stdout: 'Darwin\n' }]) {
    const server = await startTestServer({ exec }); t.after(() => server.close());
    const detected: unknown[] = []; const ssh = service([], { onRemoteSystem: (_session, system) => detected.push(system) }); t.after(() => ssh.dispose());
    const connection = await ssh.connect(sessionFor(server), { password: server.password });
    ssh.write(connection.id, 'echo usable\r'); await until(() => ssh.getLog(connection.id).includes('usable'));
    await delay(80); assert.equal(ssh.list()[0].status, 'ready'); assert.deepEqual(detected, []);
    ssh.disconnect(connection.id);
  }
});

test('hanging probe channel closes at its deadline while the terminal stays connected', async t => {
  const server = await startTestServer({ exec: { hang: true } }); t.after(() => server.close());
  const detected: unknown[] = []; const ssh = service([], { onRemoteSystem: (_session, system) => detected.push(system) }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  await until(() => server.execClosedCommands.length === 1);
  assert.equal(server.execCommands.length, 1, 'deadline exhaustion must not start a fallback probe');
  assert.deepEqual(detected, []); assert.equal(ssh.list()[0].status, 'ready');
  ssh.write(connection.id, 'echo after-timeout\r'); await until(() => ssh.getLog(connection.id).includes('after-timeout'));
});

test('probe output limit is shared across POSIX and Windows fallback channels', async t => {
  const server = await startTestServer({ exec: command => command.startsWith('powershell.exe ') ? { stdout: 'Win32NT\n', stderr: 'x'.repeat(9000) } : { stderr: 'x'.repeat(9000), code: 127 } }); t.after(() => server.close());
  const detected: unknown[] = []; const ssh = service([], { onRemoteSystem: (_session, system) => detected.push(system) }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  await until(() => server.execClosedCommands.length === 2);
  assert.deepEqual(detected, []); assert.equal(ssh.list()[0].status, 'ready');
  assert.ok(!ssh.getLog(connection.id).includes('Win32NT'));
});

test('cache callback failures are isolated from SSH and terminal interaction', async t => {
  const server = await startTestServer({ exec: { stdout: 'Darwin\n' } }); t.after(() => server.close());
  let callbacks = 0;
  const ssh = service([], { onRemoteSystem: () => { callbacks++; throw new Error('Cache write failed'); } }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  await until(() => callbacks === 1);
  ssh.write(connection.id, 'echo cache-failure-isolated\r'); await until(() => ssh.getLog(connection.id).includes('cache-failure-isolated'));
  assert.equal(ssh.list()[0].status, 'ready');
});
