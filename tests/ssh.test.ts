import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import net from 'node:net';
import { SSHService } from '../src/main/ssh';
import type { AppEvent, Session } from '../src/shared/types';
import { startTestServer } from './helpers/ssh-server';

const sessionFor = (server: { host: string; port: number; username: string }, partial: Partial<Session> = {}): Session => ({ id: 's1', name: 'Fixture', group: '', ...server, auth: 'password', favorite: false, color: '', tags: [], keepalive: 10, remotePath: '/', tunnels: [], ...partial });
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean) { for (let count = 0; count < 100; count++) { if (predicate()) return; await delay(20); } assert.fail('Timed out waiting for SSH output'); }
function service(events: AppEvent[] = [], override: Partial<ConstructorParameters<typeof SSHService>[0]> = {}) { return new SSHService({ emit: event => events.push(event), confirmHost: async () => true, promptAuth: async () => null, resolveSession: () => undefined, getCredentials: () => undefined, ...override }); }

test('host verification rejects before credentials are sent and has SHA256 fingerprint', async t => {
  let authentications = 0;
  const server = await startTestServer({ onAuth: () => authentications++ }); t.after(() => server.close());
  let fingerprint = '';
  const ssh = service([], { confirmHost: async request => { fingerprint = request.fingerprint; return false; } }); t.after(() => ssh.dispose());
  await assert.rejects(ssh.connect(sessionFor(server), { password: server.password }), /host|verification/i);
  assert.match(fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal(authentications, 0);
  assert.equal(ssh.list()[0].status, 'failed');
});

test('password session supports UTF8 terminal, resize, bounded log and SFTP after shell exit', async t => {
  const server = await startTestServer(); t.after(() => server.close());
  const events: AppEvent[] = []; const ssh = service(events); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  assert.equal(connection.status, 'ready'); assert.notEqual(connection.id, 's1');
  ssh.write(connection.id, 'echo 你好 🌍\r'); ssh.resize(connection.id, 110, 41);
  await until(() => ssh.getLog(connection.id).includes('你好 🌍') && ssh.getLog(connection.id).includes('SIZE 110x41'));
  assert.ok(events.some(event => event.type === 'terminal' && event.connectionId === connection.id));
  const sftp = await ssh.getSFTP(connection.id);
  await new Promise<void>((resolve, reject) => sftp.writeFile('/空 格.txt', 'file contents', error => error ? reject(error) : resolve()));
  assert.equal(await readFile(`${server.root}/空 格.txt`, 'utf8'), 'file contents');
  ssh.write(connection.id, 'exit\r'); await delay(100);
  assert.equal(ssh.list()[0].status, 'ready');
  assert.equal(await new Promise<string>((resolve, reject) => sftp.readFile('/空 格.txt', (error, data) => error ? reject(error) : resolve(data.toString()))), 'file contents');
  ssh.disconnect(connection.id); assert.equal(ssh.list()[0].status, 'disconnected');
  await assert.rejects(ssh.getSFTP(connection.id), /not connected/i);
});

for (const keyType of ['rsa', 'ed25519', 'ec'] as const) test(`encrypted ${keyType} private key authentication`, async t => {
  const server = await startTestServer({ keyType, passphrase: 'fixture-passphrase' }); t.after(() => server.close());
  const keyPath = `${server.root}/key.pem`; await writeFile(keyPath, server.privateKey);
  const ssh = service(); t.after(() => ssh.dispose());
  assert.equal((await ssh.connect(sessionFor(server, { auth: 'key', privateKeyPath: keyPath }), { passphrase: 'fixture-passphrase' })).status, 'ready');
});

test('keyboard interactive prompts preserve echo metadata', async t => {
  const server = await startTestServer({ keyboardInteractive: true }); t.after(() => server.close());
  const ssh = service([], { promptAuth: async prompt => { assert.equal(prompt.prompts[0].echo, false); assert.equal(prompt.name, 'Fixture'); return ['123456']; } }); t.after(() => ssh.dispose());
  assert.equal((await ssh.connect(sessionFor(server))).status, 'ready');
});

test('rejects cyclic and multilevel jumps before opening transport', async () => {
  const one = sessionFor({ host: '127.0.0.1', port: 1, username: 'test' }, { jumpSessionId: 'two' });
  const two = { ...one, id: 'two', jumpSessionId: one.id };
  const ssh = service([], { resolveSession: id => id === one.id ? one : two });
  await assert.rejects(ssh.connect(one), /cycle|jump/i); ssh.dispose();
});

test('jump uses independent host verification and credentials', async t => {
  const jumpServer = await startTestServer(); const targetServer = await startTestServer();
  t.after(async () => { await targetServer.close(); await jumpServer.close(); });
  const jump = sessionFor(jumpServer, { id: 'jump' }); const hosts: number[] = [];
  const ssh = service([], { resolveSession: id => id === 'jump' ? jump : undefined, getCredentials: () => ({ password: jumpServer.password }), confirmHost: async request => { hosts.push(request.port); return true; } }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(targetServer, { jumpSessionId: 'jump' }), { password: targetServer.password });
  assert.equal(connection.status, 'ready'); assert.deepEqual(hosts, [jumpServer.port, targetServer.port]);
});

test('each jump connection uses its own credential override instead of shared mutable credentials', async t => {
  const jumpServer=await startTestServer(), targetServer=await startTestServer();
  t.after(async()=>{await targetServer.close();await jumpServer.close();});
  const jump=sessionFor(jumpServer,{id:'jump-override'});
  const ssh=service([],{resolveSession:id=>id===jump.id?jump:undefined,getCredentials:()=>({password:'stale-credential'})});
  t.after(()=>ssh.dispose());
  const connection=await ssh.connect(sessionFor(targetServer,{jumpSessionId:jump.id}),{password:targetServer.password},{password:jumpServer.password});
  assert.equal(connection.status,'ready');
});

test('failed auth redacts credentials and a reconnect gets a new id', async t => {
  const server = await startTestServer(); t.after(() => server.close());
  const ssh = service(); t.after(() => ssh.dispose());
  const secret = 'never-print-this'; await assert.rejects(ssh.connect(sessionFor(server), { password: secret }));
  const failed = ssh.list()[0]; assert.equal(failed.status, 'failed'); assert.ok(!JSON.stringify(failed).includes(secret));
  const good = await ssh.connect(sessionFor(server), { password: server.password }); assert.notEqual(good.id, failed.id);
});

test('local and remote tunnels transfer bytes and disconnect frees bound ports', async t => {
  const server = await startTestServer(); t.after(() => server.close());
  const echo = net.createServer(socket => socket.pipe(socket)); await new Promise<void>(resolve => echo.listen(0, '127.0.0.1', resolve)); t.after(() => echo.close());
  const targetPort = (echo.address() as net.AddressInfo).port;
  const freePort = async () => { const listener = net.createServer(); await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve)); const port = (listener.address() as net.AddressInfo).port; await new Promise<void>(resolve => listener.close(() => resolve())); return port; };
  const localPort = await freePort(), remotePort = await freePort();
  const ssh = service(); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server, { tunnels: [{ id: 'l', kind: 'local', bindPort: localPort, targetHost: '127.0.0.1', targetPort }, { id: 'r', kind: 'remote', bindPort: remotePort, targetHost: '127.0.0.1', targetPort }] }), { password: server.password });
  for (const port of [localPort, remotePort]) assert.equal(await new Promise<string>((resolve, reject) => { const socket = net.connect(port, '127.0.0.1', () => socket.write('tunnel')); socket.on('data', data => { resolve(data.toString()); socket.destroy(); }); socket.on('error', reject); }), 'tunnel');
  ssh.disconnect(connection.id); await delay(50);
  const listener = net.createServer(); await new Promise<void>((resolve, reject) => { listener.on('error', reject); listener.listen(localPort, '127.0.0.1', resolve); }); await new Promise<void>(resolve => listener.close(() => resolve()));
});

test('changed key on the same host and port blocks authentication', async t => {
  const first = await startTestServer();
  let trusted = '';
  const ssh = service([], { confirmHost: async request => { if (!trusted) { trusted = request.fingerprint; return true; } return trusted === request.fingerprint; } }); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(first), { password: first.password }); ssh.disconnect(connection.id);
  const port = first.port; await first.close();
  let attempts = 0;
  const second = await startTestServer({ port, onAuth: () => attempts++ }); t.after(() => second.close());
  assert.equal(second.port, port);
  await assert.rejects(ssh.connect(sessionFor(second), { password: second.password }), /host|verification/i);
  assert.equal(attempts, 0);
});

test('disconnect while host confirmation is pending cancels authentication', async t => {
  let attempts = 0;
  const server = await startTestServer({ onAuth: () => attempts++ }); t.after(() => server.close());
  let answer: (accepted: boolean) => void = () => {};
  let prompting = false;
  const ssh = service([], { confirmHost: () => new Promise(resolve => { prompting = true; answer = resolve; }) }); t.after(() => ssh.dispose());
  const pending = ssh.connect(sessionFor(server), { password: server.password });
  await until(() => prompting); ssh.disconnect(ssh.list()[0].id); answer(true);
  await assert.rejects(pending, /closed/i);
  assert.equal(attempts, 0); assert.equal(ssh.list()[0].status, 'disconnected');
});

test('terminal log uses a bounded UTF8 buffer', async t => {
  const server = await startTestServer(); t.after(() => server.close());
  const ssh = service(); t.after(() => ssh.dispose());
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  const text = '你'.repeat(1100000);
  ssh.write(connection.id, `echo ${text}\r`);
  await until(() => ssh.getLog(connection.id).length >= 1100000);
  ssh.write(connection.id, `echo ${text}END\r`);
  await until(() => ssh.getLog(connection.id).endsWith('END\r\n$ '));
  assert.ok(ssh.getLog(connection.id).length <= 2 * 1024 * 1024);
  assert.ok(!ssh.getLog(connection.id).includes('\ufffd'));
});

test('uses SSH_AUTH_SOCK for agent authentication', async t => {
  const { spawn, execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { access } = await import('node:fs/promises');
  const server = await startTestServer(); t.after(() => server.close());
  const keyPath = `${server.root}/agent-key`; await writeFile(keyPath, server.privateKey, { mode: 0o600 });
  const socketPath = `${server.root}/agent.sock`;
  const agent = spawn('/usr/bin/ssh-agent', ['-D', '-a', socketPath], { stdio: 'ignore' });
  t.after(() => { agent.kill(); });
  for (let count = 0; ; count++) { try { await access(socketPath); break; } catch { if (count > 100) throw new Error('Test ssh-agent did not start'); await delay(10); } }
  await promisify(execFile)('/usr/bin/ssh-add', [keyPath], { env: { ...process.env, SSH_AUTH_SOCK: socketPath } });
  const previous = process.env.SSH_AUTH_SOCK; process.env.SSH_AUTH_SOCK = socketPath;
  t.after(() => { if (previous === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = previous; });
  const ssh = service(); t.after(() => ssh.dispose());
  assert.equal((await ssh.connect(sessionFor(server, { auth: 'agent' }))).status, 'ready');
});
