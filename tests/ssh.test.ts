import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import net from 'node:net';
import ssh2 from 'ssh2';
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

test('saved key resolver authenticates without a private key path', async t => {
  const server=await startTestServer({keyType:'ed25519'});t.after(()=>server.close());
  const ssh=service([], {resolveSavedKey:async id=>{if(id!=='saved-ed25519')throw new Error('Unknown saved key');return {privateKey:server.privateKey};}});
  t.after(()=>ssh.dispose());
  const connection=await ssh.connect(sessionFor(server,{auth:'key',savedKeyId:'saved-ed25519'}));
  assert.equal(connection.status,'ready');
  ssh.write(connection.id,'echo saved-key-authenticated\r');
  await until(()=>ssh.getLog(connection.id).includes('saved-key-authenticated'));
});

test('saved key passphrase is used only when no explicit passphrase is supplied', async t => {
  const passphrase='saved-key-fixture-passphrase';
  const server=await startTestServer({keyType:'ec',passphrase});t.after(()=>server.close());
  for(const explicit of [undefined,passphrase]) {
    const ssh=service([], {resolveSavedKey:async()=>({privateKey:server.privateKey,passphrase:explicit===undefined?passphrase:'stale-saved-passphrase'})});
    t.after(()=>ssh.dispose());
    const connection=await ssh.connect(sessionFor(server,{auth:'key',savedKeyId:'saved-encrypted-key'}),{passphrase:explicit});
    assert.equal(connection.status,'ready');
  }
  const events:AppEvent[]=[];
  const ssh=service(events,{resolveSavedKey:async()=>({privateKey:server.privateKey,passphrase})});t.after(()=>ssh.dispose());
  await assert.rejects(ssh.connect(sessionFor(server,{auth:'key',savedKeyId:'saved-encrypted-key'}),{passphrase:''}));
  assert.equal(JSON.stringify(events).includes(passphrase),false);
  assert.equal(JSON.stringify(events).includes('PRIVATE KEY'),false);
  assert.equal(JSON.stringify(events).includes(server.privateKey.split(/\r?\n/)[1]),false);
});

test('missing or unavailable saved keys fail closed without file fallback or secret errors', async t => {
  let authentications=0;
  const server=await startTestServer({onAuth:()=>authentications++});t.after(()=>server.close());
  const keyPath=`${server.root}/valid-fallback.key`;await writeFile(keyPath,server.privateKey);
  const missing=service();t.after(()=>missing.dispose());
  await assert.rejects(missing.connect(sessionFor(server,{auth:'key',savedKeyId:'missing-key',privateKeyPath:keyPath})),/saved|保存/i);
  const sentinel='resolver-private-passphrase';const events:AppEvent[]=[];
  const unavailable=service(events,{resolveSavedKey:async()=>{throw new Error(`${sentinel}\n${server.privateKey}`);}});t.after(()=>unavailable.dispose());
  await assert.rejects(unavailable.connect(sessionFor(server,{auth:'key',savedKeyId:'locked-key',privateKeyPath:keyPath})),error=>{
    const message=String(error);assert.equal(message.includes(sentinel),false);assert.equal(message.includes('PRIVATE KEY'),false);assert.equal(message.includes(server.privateKey.split(/\r?\n/)[1]),false);return /saved|保存/i.test(message);
  });
  assert.equal(authentications,0);
  assert.equal(JSON.stringify(events).includes(sentinel),false);
  assert.equal(JSON.stringify(events).includes('PRIVATE KEY'),false);
  assert.equal(JSON.stringify(events).includes(server.privateKey.split(/\r?\n/)[1]),false);
});

test('saved keys for target and jump resolve independently without legacy session passphrases', async t => {
  const jumpPassphrase='saved-jump-passphrase',targetPassphrase='saved-target-passphrase';
  const jumpServer=await startTestServer({passphrase:jumpPassphrase}),targetServer=await startTestServer({keyType:'ec',passphrase:targetPassphrase});
  t.after(async()=>{await targetServer.close();await jumpServer.close();});
  const jump=sessionFor(jumpServer,{id:'saved-jump',auth:'key',savedKeyId:'jump-key'});
  const hosts:number[]=[];
  const ssh=service([],{
    resolveSession:id=>id===jump.id?jump:undefined,getCredentials:()=>({passphrase:'legacy-wrong-passphrase'}),
    resolveSavedKey:async id=>id==='jump-key'?{privateKey:jumpServer.privateKey,passphrase:jumpPassphrase}:id==='target-key'?{privateKey:targetServer.privateKey,passphrase:targetPassphrase}:Promise.reject(new Error('Unknown key')),
    confirmHost:async request=>{hosts.push(request.port);return true;}
  });t.after(()=>ssh.dispose());
  const connection=await ssh.connect(sessionFor(targetServer,{auth:'key',savedKeyId:'target-key',jumpSessionId:jump.id}));
  assert.equal(connection.status,'ready');assert.deepEqual(hosts,[jumpServer.port,targetServer.port]);
});

test('saved target and jump use their own explicit passphrase overrides', async t => {
  const jumpPassphrase='override-jump-passphrase',targetPassphrase='override-target-passphrase';
  const jumpServer=await startTestServer({passphrase:jumpPassphrase}),targetServer=await startTestServer({passphrase:targetPassphrase});
  t.after(async()=>{await targetServer.close();await jumpServer.close();});
  const jump=sessionFor(jumpServer,{id:'saved-jump-override',auth:'key',savedKeyId:'jump-override-key'});
  const ssh=service([],{
    resolveSession:id=>id===jump.id?jump:undefined,getCredentials:()=>({passphrase:'wrong-legacy'}),
    resolveSavedKey:async id=>({privateKey:id==='jump-override-key'?jumpServer.privateKey:targetServer.privateKey,passphrase:'wrong-saved'})
  });t.after(()=>ssh.dispose());
  assert.equal((await ssh.connect(sessionFor(targetServer,{auth:'key',savedKeyId:'target-override-key',jumpSessionId:jump.id}),{passphrase:targetPassphrase},{passphrase:jumpPassphrase})).status,'ready');
});

test('disconnect during saved key resolution prevents authentication', async t => {
  let authentications=0;
  const server=await startTestServer({onAuth:()=>authentications++});t.after(()=>server.close());
  let resolving=false;let finish:(key:{privateKey:string})=>void=()=>{};
  const ssh=service([],{resolveSavedKey:()=>new Promise(resolve=>{resolving=true;finish=resolve;})});t.after(()=>ssh.dispose());
  const pending=ssh.connect(sessionFor(server,{auth:'key',savedKeyId:'slow-key'}));
  void pending.catch(()=>{});
  await until(()=>resolving);ssh.disconnect(ssh.list()[0].id);finish({privateKey:server.privateKey});
  await assert.rejects(pending,/closed/i);
  assert.equal(authentications,0);assert.equal(ssh.list()[0].status,'disconnected');
});

test('encrypted Ed25519 key with a leading-zero public byte authenticates', async t => {
  // Disposable, checked-in test key generated by OpenSSH. Its public key starts
  // with a real 0x00 byte, which must remain part of the 32-byte Ed25519 key.
  const privateKey = await readFile(new URL('./fixtures/ed25519-leading-zero.TEST-ONLY.key', import.meta.url), 'utf8');
  const parsed = ssh2.utils.parseKey(privateKey, 'fixture-passphrase');
  if (parsed instanceof Error) throw parsed;
  const publicKey = (Array.isArray(parsed) ? parsed[0] : parsed).getPublicSSH();
  assert.equal(publicKey.readUInt32BE(15), 32);
  assert.equal(publicKey[19], 0);
  const server = await startTestServer({ privateKey, passphrase: 'fixture-passphrase' }); t.after(() => server.close());
  const keyPath = `${server.root}/leading-zero.key`; await writeFile(keyPath, privateKey);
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

test('duplicateChannel multiplexes a shell without re-authenticating and survives sibling disconnect', async t => {
  let authentications = 0;
  const server = await startTestServer({ onAuth: () => authentications++ }); t.after(() => server.close());
  const events: AppEvent[] = [];
  let sessionName = 'Fixture';
  const ssh = service(events, { resolveSession: id => id === 's1' ? sessionFor(server, { name: sessionName }) : undefined }); t.after(() => ssh.dispose());
  const first = await ssh.connect(sessionFor(server), { password: server.password });
  assert.equal(authentications, 1);
  ssh.resize(first.id, 132, 42);
  const second = await ssh.duplicateChannel(first.id);
  assert.equal(second.status, 'ready');
  assert.notEqual(second.id, first.id);
  assert.equal(authentications, 1, 'duplicating SSH channel must not trigger another authentication');
  assert.equal(ssh.endpointIdentity(second.id), ssh.endpointIdentity(first.id));
  ssh.write(first.id, 'echo first-channel\r');
  ssh.write(second.id, 'echo second-channel\r');
  await until(() => ssh.getLog(first.id).includes('first-channel') && ssh.getLog(second.id).includes('second-channel'));
  assert.equal(ssh.getLog(first.id).includes('second-channel'), false);
  assert.equal(ssh.getLog(second.id).includes('first-channel'), false);
  sessionName = 'Renamed';
  ssh.syncSessionName('s1', sessionName);
  assert.ok(ssh.list().every(item => item.name === 'Renamed'));
  ssh.disconnect(first.id);
  assert.equal(ssh.list().find(item => item.id === first.id)?.status, 'disconnected');
  assert.equal(ssh.list().find(item => item.id === second.id)?.status, 'ready');
  await assert.rejects(ssh.duplicateChannel(first.id), /未就绪/);
  ssh.write(second.id, 'echo still-alive\r');
  await until(() => ssh.getLog(second.id).includes('still-alive'));
  const sftp = await ssh.getSFTP(second.id);
  await new Promise<void>((resolve, reject) => sftp.writeFile('/channel-two.txt', 'ok', error => error ? reject(error) : resolve()));
  assert.equal(await readFile(`${server.root}/channel-two.txt`, 'utf8'), 'ok');
  ssh.disconnect(second.id);
  assert.equal(ssh.list().find(item => item.id === second.id)?.status, 'disconnected');
  await assert.rejects(ssh.getSFTP(second.id), /not connected/i);
});

test('transport drop fails all channels sharing a duplicated SSH transport', async t => {
  const server = await startTestServer(); t.after(() => server.close());
  const ssh = service(); t.after(() => ssh.dispose());
  const first = await ssh.connect(sessionFor(server), { password: server.password });
  const second = await ssh.duplicateChannel(first.id);
  await server.close();
  await until(() => ssh.list().every(item => item.status === 'failed'));
  assert.equal(ssh.list().find(item => item.id === first.id)?.status, 'failed');
  assert.equal(ssh.list().find(item => item.id === second.id)?.status, 'failed');
});
