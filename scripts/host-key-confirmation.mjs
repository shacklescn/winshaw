import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-host-key-confirmation-'));
const fixtures = new Set();
let app;
const start = async options => { const fixture = await startTestServer(options); fixtures.add(fixture); return fixture; };
const stop = async fixture => { await fixture.close(); fixtures.delete(fixture); };
const close = async () => {
  if (!app) return;
  const child = app.process();
  if (child.exitCode === null && child.signalCode === null) {
    let timer;
    const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); });
    try { await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]); await exited; } finally { clearTimeout(timer); }
  }
  app = undefined;
};
const launch = async () => {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  // Native system dialogs are answered at their Electron boundary; SSH, IPC,
  // application persistence and the actual dialog options remain production code.
  await app.evaluate(({ dialog }) => {
    globalThis.hostConfirmationDialogs = []; globalThis.hostConfirmationResponse = 0;
    dialog.showMessageBox = async (...args) => {
      const { title, message, detail, buttons, defaultId, cancelId } = args.at(-1);
      globalThis.hostConfirmationDialogs.push({ title, message, detail, buttons, defaultId, cancelId });
      return { response: title === '确认服务器身份' ? 1 : globalThis.hostConfirmationResponse, checkboxChecked: false };
    };
  });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  return page;
};
try {
  let attempts = 0;
  let server = await start({ onAuth: () => attempts++ });
  let page = await launch();
  const errors = []; const watch = () => page.on('pageerror', error => errors.push(error.message)); watch();
  const known = () => page.evaluate(() => window.winshaw.knownHosts());
  const diskKnown = async () => JSON.parse(await readFile(path.join(profile, 'hosts.json'), 'utf8'));
  const dialogs = () => app.evaluate(() => [...globalThis.hostConfirmationDialogs]);
  const session = await page.evaluate(value => window.winshaw.saveSession(value), {
    id: crypto.randomUUID(), name: '指纹重置验收', group: '本机验收', host: server.host, port: server.port, username: server.username,
    auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [],
  });
  const connect = password => page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }).then(connection => ({ ok: true, id: connection.id, status: connection.status }), error => ({ ok: false, message: error.message })), { id: session.id, password });
  const host = `${server.host}:${server.port}`;
  const first = await connect(server.password); assert.equal(first.status, 'ready');
  const original = (await known())[host]; assert.match(original, /^SHA256:/);
  assert.equal((await diskKnown())[host], original);
  await page.evaluate(id => window.winshaw.disconnect(id), first.id);
  await app.evaluate(() => { globalThis.hostConfirmationDialogs = []; });
  const unchanged = await connect(server.password); assert.equal(unchanged.status, 'ready');
  assert.deepEqual(await dialogs(), [], 'an unchanged saved host key does not prompt again');
  await page.evaluate(id => window.winshaw.disconnect(id), unchanged.id);

  const port = server.port; await stop(server); attempts = 0;
  server = await start({ port, onAuth: () => attempts++ });
  assert.equal((await connect(server.password)).ok, false, 'cancelling a changed-host prompt blocks the connection');
  assert.equal(attempts, 0, 'cancellation happens before password authentication');
  assert.equal((await known())[host], original); assert.equal((await diskKnown())[host], original);
  const changed = (await dialogs()).find(item => item.title === '主机指纹已改变'); assert.ok(changed);
  assert.ok(changed.buttons.includes('信任新指纹并连接'), 'a changed host key offers an explicit trust-and-connect action');
  assert.equal(changed.buttons[0], '取消连接'); assert.equal(changed.defaultId, 0); assert.equal(changed.cancelId, 0);
  const fingerprints = changed.detail.match(/SHA256:[A-Za-z0-9+/]+/g) || [];
  assert.equal(fingerprints.length, 2, 'confirmation displays both old and new SHA256 fingerprints');
  assert.equal(fingerprints[0], original); const replacement = fingerprints[1]; assert.notEqual(replacement, original);
  assert.ok(changed.message.includes(host), 'the confirmation identifies the affected host and port');
  assert.equal(JSON.stringify(await dialogs()).includes(server.password), false, 'fingerprint confirmations contain no connection password');

  await app.evaluate(() => { globalThis.hostConfirmationResponse = 1; });
  const accepted = await connect(server.password); assert.equal(accepted.status, 'ready', 'explicit trust permits authentication against the reset test server');
  assert.ok(attempts > 0); assert.equal((await known())[host], replacement); assert.equal((await diskKnown())[host], replacement);
  const listing = await page.evaluate(id => window.winshaw.listFiles({ side: 'remote', connectionId: id, path: '/' }), accepted.id);
  assert.equal(listing.path, '/', 'SFTP remains available after replacing a trusted host key');
  await page.evaluate(id => window.winshaw.disconnect(id), accepted.id);
  await app.evaluate(() => { globalThis.hostConfirmationDialogs = []; });
  assert.equal((await connect('deliberately-wrong-password')).ok, false, 'trusting a new fingerprint never bypasses password authentication');
  assert.equal((await known())[host], replacement); assert.equal((await diskKnown())[host], replacement);
  assert.deepEqual(await dialogs(), [], 'the trusted replacement does not prompt again even when password authentication fails');

  await close(); page = await launch(); watch();
  assert.equal((await known())[host], replacement);
  const reopened = await connect(server.password); assert.equal(reopened.status, 'ready');
  assert.deepEqual(await dialogs(), [], 'the trusted replacement persists across application restart');
  await page.evaluate(id => window.winshaw.disconnect(id), reopened.id);
  assert.deepEqual(errors, [], 'changed-host confirmation produces no renderer errors');
  console.log('PASS: changed-host confirmation shows old/new fingerprints and cancel default, cancellation prevents authentication and preserves trust, explicit trust replaces the fingerprint, wrong passwords still fail, SFTP and restart reuse the trusted replacement');
} finally {
  await close();
  for (const fixture of fixtures) await fixture.close();
  await rm(profile, { recursive: true, force: true });
}
