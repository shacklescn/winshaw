import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const workspace = await mkdtemp(path.join(tmpdir(), 'winshaw-saved-keys-'));
const profile = path.join(workspace, 'profile'); await mkdir(profile);
const server = await startTestServer({ keyType: 'ed25519' });
const phrase = 'fixture-vault-passphrase';
const encryptedServer = await startTestServer({ keyType: 'rsa', passphrase: phrase });
const jumpPhrase = 'fixture-jump-passphrase';
const jumpServer = await startTestServer({ keyType: 'ec', passphrase: jumpPhrase });
let modelRequest = '';
const model = http.createServer(async (request, response) => {
  for await (const chunk of request) modelRequest += chunk.toString();
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: 'Key 库故障不影响 AI' } }] }));
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
const keyPath = path.join(workspace, 'import-test.key'); await writeFile(keyPath, server.privateKey, { mode: 0o600 });
let app;
const launch = async () => {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  await app.evaluate(({ dialog }, keyPath) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [keyPath] }); }, keyPath);
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  await page.evaluate(() => { window.keyTestEvents = []; window.winshaw.onEvent(event => window.keyTestEvents.push(event)); });
  return page;
};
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
try {
  let page = await launch();
  const errors = []; const watch = () => page.on('pageerror', error => errors.push(error.message)); watch();
  const manager = () => page.getByRole('dialog', { name: 'SSH Key 管理', exact: true });
  const openManager = async () => { await page.getByRole('button', { name: 'SSH Key 管理', exact: true }).click(); await manager().waitFor(); };
  const closeManager = async () => { await manager().getByRole('button', { name: '完成', exact: true }).click(); await manager().waitFor({ state: 'hidden' }); };
  const sessionValue = (fixture, name, savedKeyId) => ({ id: crypto.randomUUID(), name, group: 'Key 验收', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'key', savedKeyId,
    favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
  const publicDataIsSafe = async () => {
    const text = JSON.stringify(await page.evaluate(async () => ({ keys: await window.winshaw.listSSHKeys(), bootstrap: await window.winshaw.bootstrap(), events: window.keyTestEvents })));
    assert.equal(text.includes('PRIVATE KEY'), false, 'public IPC must not return private key material'); assert.equal(text.includes(phrase), false, 'public IPC must not return a saved passphrase');
    assert.equal(text.includes(jumpPhrase), false, 'jump passphrases stay private too');
    const disk = await readFile(path.join(profile, 'ssh-keys.json'), 'utf8');
    assert.equal(disk.includes('PRIVATE KEY'), false, 'vault file must contain encrypted private material'); assert.equal(disk.includes(phrase), false, 'vault file must contain encrypted passphrases');
    assert.equal(disk.includes(jumpPhrase), false, 'jump passphrases are encrypted');
  };
  await page.getByRole('button', { name: 'SSH Key 管理', exact: true }).waitFor({ timeout: 2000 });
  await openManager(); await manager().getByRole('button', { name: '导入 Key', exact: true }).click();
  await manager().getByLabel('Key 名称', { exact: true }).fill('共享登录 Key');
  await manager().getByRole('button', { name: '选择导入的私钥', exact: true }).click();
  await waitUntil(async () => await manager().getByLabel('私钥文件路径', { exact: true }).inputValue() === keyPath, 'native import picker fills its path');
  assert.equal(await manager().getByLabel('私钥文件路径', { exact: true }).inputValue(), keyPath);
  await manager().getByRole('button', { name: '保存 Key', exact: true }).click(); await manager().getByRole('article', { name: '共享登录 Key', exact: true }).waitFor();
  const plain = (await page.evaluate(() => window.winshaw.listSSHKeys())).find(key => key.name === '共享登录 Key');
  assert.equal(plain.encrypted, false); await publicDataIsSafe(); await closeManager();

  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  let form = page.getByRole('dialog', { name: '新建 SSH 会话', exact: true });
  await form.getByLabel('会话名称', { exact: true }).fill('保存 Key 登录'); await form.getByLabel('主机地址', { exact: true }).fill(server.host);
  await form.getByLabel('端口', { exact: true }).fill(String(server.port)); await form.getByLabel('用户名', { exact: true }).fill(server.username);
  await form.getByLabel('认证方式').selectOption('key'); await form.getByLabel('私钥来源').selectOption('saved');
  await form.getByLabel('已保存的 Key').selectOption(plain.id);
  assert.equal(await form.locator('input[type="password"]').count(), 0, 'saved Key source does not save another per-session passphrase');
  await form.getByRole('button', { name: '管理 Key', exact: true }).click(); await manager().waitFor(); await page.keyboard.press('Escape'); await manager().waitFor({ state: 'hidden' });
  assert.equal(await form.isVisible(), true, 'closing nested Key manager retains the session form');
  await waitUntil(() => form.getByLabel('已保存的 Key').isEnabled(), 'saved Key choices refresh after nested manager');
  await form.getByRole('button', { name: '保存会话', exact: true }).click(); await form.waitFor({ state: 'hidden' });
  const session = (await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(item => item.name === '保存 Key 登录');
  assert.equal(session.savedKeyId, plain.id); assert.equal(session.privateKeyPath, undefined);
  await rm(keyPath); await close(); page = await launch(); watch();
  await page.locator('.session-item').filter({ hasText: '保存 Key 登录' }).locator('.session-connect').click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.some(item => item.sessionId === session.id && item.status === 'ready'), 'saved Key connects after restart without its original file', 35000);
  assert.equal(await page.getByRole('dialog', { name: '连接认证', exact: true }).count(), 0, 'unencrypted saved Key needs no generic credential dialog');
  const second = await page.evaluate(value => window.winshaw.saveSession(value), sessionValue(server, '复用同一 Key', plain.id));
  assert.equal((await page.evaluate(id => window.winshaw.connect(id), second.id)).status, 'ready');
  const deletion = await page.evaluate(id => window.winshaw.deleteSSHKey(id).then(() => '', error => error.message), plain.id);
  assert.ok(/引用/.test(deletion), 'main process blocks deletion of a referenced Key');

  await openManager(); let card = manager().getByRole('article', { name: '共享登录 Key', exact: true });
  await card.getByRole('button', { name: '重命名', exact: true }).click(); await manager().getByLabel('Key 名称', { exact: true }).fill('共享 Key 已改名');
  await manager().getByRole('button', { name: '保存名称', exact: true }).click(); card = manager().getByRole('article', { name: '共享 Key 已改名', exact: true }); await card.waitFor();
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(item => item.id === session.id).savedKeyId, plain.id);
  const destination = path.join(workspace, 'exported.key'); await writeFile(destination, 'old-public-file'); await chmod(destination, 0o644);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, destination);
  await card.getByRole('button', { name: '导出', exact: true }).click();
  await waitUntil(async () => await readFile(destination, 'utf8') === server.privateKey, 'export restores original private bytes');
  assert.equal((await stat(destination)).mode & 0o777, 0o600, 'overwritten private exports have mode 0600');
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }); });
  assert.equal(await page.evaluate(id => window.winshaw.exportSSHKey(id), plain.id), false);
  assert.equal(await readFile(destination, 'utf8') === server.privateKey, true, 'cancel leaves the previous file untouched');

  const pasteImport = async (name, remember) => {
    await manager().getByRole('button', { name: '导入 Key', exact: true }).click(); await manager().getByLabel('Key 名称', { exact: true }).fill(name);
    await manager().getByLabel('导入方式').selectOption('text'); await manager().getByLabel('私钥内容', { exact: true }).fill(encryptedServer.privateKey);
    await manager().getByLabel('私钥口令（可选）').fill(phrase); if (remember) await manager().getByLabel('保存此 Key 的口令', { exact: true }).check();
    await manager().getByRole('button', { name: '保存 Key', exact: true }).click(); await manager().getByRole('article', { name, exact: true }).waitFor();
    return (await page.evaluate(() => window.winshaw.listSSHKeys())).find(key => key.name === name);
  };
  const askKey = await pasteImport('连接时解锁', false); assert.equal(askKey.encrypted, true); assert.equal(askKey.hasSavedPassphrase, false);
  const savedPhrase = await pasteImport('已保存口令', true); assert.equal(savedPhrase.hasSavedPassphrase, true); await publicDataIsSafe();
  await mkdir(path.resolve('artifacts'), { recursive: true }); await page.screenshot({ path: path.resolve('artifacts/winshaw-saved-keys-light.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1060, 700));
  await page.evaluate(() => window.winshaw.saveSettings({ theme: 'dark' }));
  await waitUntil(() => page.evaluate(() => document.documentElement.dataset.theme === 'dark'), 'Key manager dark theme');
  const box = await manager().boundingBox(); assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1060 && box.y + box.height <= 700, 'Key manager fits the minimum window');
  await manager().getByRole('button', { name: '完成', exact: true }).waitFor(); await page.screenshot({ path: path.resolve('artifacts/winshaw-saved-keys-minimum-dark.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1440, 940));
  await page.evaluate(() => window.winshaw.saveSettings({ theme: 'light' }));
  await closeManager();
  const askSession = await page.evaluate(value => window.winshaw.saveSession(value), sessionValue(encryptedServer, '需要口令的 Key', askKey.id));
  const nativeConnect = async (cancel) => {
    const pending = page.evaluate(id => window.winshaw.connect(id).then(connection => ({ ok: true, status: connection.status }), error => ({ ok: false, message: error.message })), askSession.id);
    await waitUntil(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => Boolean(window.getParentWindow()))), 'encrypted saved Key prompts natively');
    const auth = await app.waitForEvent('window', { predicate: candidate => candidate !== page, timeout: 1000 }).catch(() => app.windows().find(candidate => candidate !== page));
    assert.ok(auth); await auth.locator('input[type="password"]').waitFor();
    if (cancel) await auth.getByRole('button', { name: '取消', exact: true }).click();
    else { await auth.locator('input[type="password"]').fill(phrase); await auth.getByRole('button', { name: '继续', exact: true }).click(); }
    return pending;
  };
  assert.equal((await nativeConnect(true)).ok, false); assert.equal((await nativeConnect(false)).status, 'ready');
  const remembered = await page.evaluate(async value => {
    const legacy = await window.winshaw.saveSession({ ...value, auth: 'password', savedKeyId: undefined }, { password: 'unused-legacy-password', passphrase: 'wrong-legacy-passphrase', remember: true });
    return window.winshaw.saveSession({ ...legacy, auth: 'key', savedKeyId: value.savedKeyId });
  }, sessionValue(encryptedServer, '忽略旧会话口令', savedPhrase.id));
  assert.equal((await page.evaluate(id => window.winshaw.connect(id), remembered.id)).status, 'ready');
  const jumpKey = await page.evaluate(({ text, passphrase }) => window.winshaw.importSSHKey({ name: '跳板独立 Key', source: { kind: 'text', text }, passphrase }), { text: jumpServer.privateKey, passphrase: jumpPhrase });
  const jump = await page.evaluate(value => window.winshaw.saveSession(value), sessionValue(jumpServer, '双提示跳板', jumpKey.id));
  const target = await page.evaluate(value => window.winshaw.saveSession(value), { ...sessionValue(encryptedServer, '双提示目标', askKey.id), jumpSessionId: jump.id });
  const dualPending = page.evaluate(id => window.winshaw.connect(id).then(connection => ({ status: connection.status }), error => ({ message: error.message })), target.id);
  for (const [name, secret] of [['双提示跳板', jumpPhrase], ['双提示目标', phrase]]) {
    let auth;
    await waitUntil(async () => {
      for (const candidate of app.windows()) {
        if (candidate === page || candidate.isClosed()) continue;
        if (await candidate.getByRole('heading', { name: `解锁 SSH Key · ${name}`, exact: true }).count()) { auth = candidate; return true; }
      }
      return false;
    }, `native prompt belongs to ${name}`);
    await auth.locator('input[type="password"]').fill(secret); await auth.getByRole('button', { name: '继续', exact: true }).click();
  }
  assert.equal((await dualPending).status, 'ready', 'target and jump use independently prompted private keys and passphrases');
  const exportedSessionPath = path.join(workspace, 'sessions.json');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, exportedSessionPath);
  await page.evaluate(() => window.winshaw.exportSessions());
  const exportedSessions = await readFile(exportedSessionPath, 'utf8'); assert.equal(exportedSessions.includes('PRIVATE KEY'), false); assert.equal(exportedSessions.includes(phrase), false);
  const imported = await page.evaluate(() => window.winshaw.importSessions('json')); assert.ok(imported.warnings.length > 0); assert.equal(imported.sessions.some(item => item.savedKeyId), false);
  const removable = await page.evaluate(text => window.winshaw.importSSHKey({ name: '可删除的副本', source: { kind: 'text', text } }), server.privateKey);
  await openManager(); await manager().getByRole('article', { name: '可删除的副本', exact: true }).getByRole('button', { name: '删除', exact: true }).click();
  await manager().getByRole('button', { name: '删除 Key', exact: true }).click();
  await waitUntil(async () => !(await page.evaluate(() => window.winshaw.listSSHKeys())).some(key => key.id === removable.id), 'unreferenced Key can be removed through the manager');
  await closeManager();
  await publicDataIsSafe(); assert.deepEqual(errors, []);
  await page.evaluate(baseUrl => window.winshaw.saveAIConfig({ provider: 'compatible', baseUrl, model: 'vault-isolation-fixture' }), `http://127.0.0.1:${model.address().port}/v1`);
  await close(); await writeFile(path.join(profile, 'ssh-keys.json'), '{"version":1,"keys":');
  page = await launch(); watch();
  const unavailable = await page.evaluate(() => window.winshaw.listSSHKeys().then(() => false, () => true)); assert.equal(unavailable, true);
  const passwordSession = await page.evaluate(value => window.winshaw.saveSession(value), { ...sessionValue(server, '损坏库仍可密码登录', undefined), auth: 'password' });
  assert.equal((await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: passwordSession.id, password: server.password })).status, 'ready');
  const legacyPath = path.join(workspace, 'legacy-path.key'); await writeFile(legacyPath, server.privateKey, { mode: 0o600 });
  const fileSession = await page.evaluate(value => window.winshaw.saveSession(value), { ...sessionValue(server, '损坏库仍可路径登录', undefined), privateKeyPath: legacyPath });
  assert.equal((await page.evaluate(id => window.winshaw.connect(id), fileSession.id)).status, 'ready');
  const answer = await page.evaluate(() => window.winshaw.askAI({ id: crypto.randomUUID(), mode: 'command', prompt: '确认 Key 库故障不影响 AI' }));
  assert.equal(answer.text, 'Key 库故障不影响 AI'); assert.equal(modelRequest.includes('PRIVATE KEY'), false);
  assert.deepEqual(errors, []);
  console.log('PASS: native-encrypted Key file/paste import, session reference, restart and file independence, shared login, rename/delete safeguards, original-byte 0600 export/cancel, native phrase prompt/cancel, independent jump/target prompts, saved phrase and legacy isolation, no secret IPC/config/session export, corrupt-vault isolation preserving password/path SSH and real HTTP AI');
} finally { await close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await server.close(); await encryptedServer.close(); await jumpServer.close(); await rm(workspace, { recursive: true, force: true }); }
