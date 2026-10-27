import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

// A read-only input, lost manual edits, or a broken browse result must fail here.
// Authentication uses a real encrypted private key and a loopback SSH server.
const require = createRequire(import.meta.url);
const passphrase = 'key-path-fixture-passphrase';
const fixture = await startTestServer({ passphrase, keyType: 'ed25519' });
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-key-path-'));
const typedPath = path.join(profile, '手动 private key');
const browsedPath = path.join(profile, '浏览 private key');
await writeFile(typedPath, fixture.privateKey, { mode: 0o600 });
await writeFile(browsedPath, fixture.privateKey, { mode: 0o600 });
let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  // Replace only native dialogs; session persistence and SSH remain real.
  await app.evaluate(({ dialog }, keyPath) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [keyPath] });
  }, browsedPath);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('会话名称', { exact: true }).fill('私钥路径验收');
  await form.getByLabel('主机地址', { exact: true }).fill(fixture.host);
  await form.getByLabel('端口', { exact: true }).fill(String(fixture.port));
  await form.getByLabel('用户名', { exact: true }).fill(fixture.username);
  await form.locator('select').first().selectOption('key');
  assert.equal(await form.locator('.input-action input').evaluate(input => input.readOnly), false, 'private key path must accept direct text entry');
  const keyInput = form.getByRole('textbox', { name: '私钥文件路径', exact: true });
  await keyInput.fill('   ');
  await form.getByRole('button', { name: '保存会话', exact: true }).click();
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.length, 0, 'a blank key path must not be saved');
  await form.getByText('请输入或选择私钥文件路径。', { exact: true }).waitFor();
  await form.getByRole('button', { name: '选择私钥', exact: true }).click();
  await waitUntil(async () => await keyInput.inputValue() === browsedPath, 'browse result populates path');
  assert.equal(await keyInput.inputValue(), browsedPath, 'browsing populates the editable path');
  await keyInput.fill(`  ${typedPath}  `);
  await form.locator('input[type="password"]').fill(passphrase);
  await form.getByRole('button', { name: '保存并连接', exact: true }).click();
  await waitUntil(async () => {
    const connections = (await page.evaluate(() => window.winshaw.bootstrap())).connections;
    const failed = connections.find(item => item.status === 'failed');
    if (failed) throw new Error(`Typed private key SSH authentication failed: ${failed.error}`);
    return connections.some(item => item.status === 'ready');
  }, 'typed private key SSH authentication', 35000);
  const saved = await page.evaluate(async () => (await window.winshaw.bootstrap()).state.sessions.find(item => item.name === '私钥路径验收'));
  assert.equal(saved.auth, 'key');
  assert.equal(saved.privateKeyPath, typedPath, 'the typed path replaces the browse result and is persisted without outer whitespace');

  await page.getByRole('button', { name: '管理 私钥路径验收', exact: true }).click();
  await page.getByRole('button', { name: '编辑会话', exact: true }).click();
  assert.equal(await keyInput.inputValue(), typedPath, 'editing restores the saved manual path');
  await form.getByRole('button', { name: '选择私钥', exact: true }).click();
  await waitUntil(async () => await keyInput.inputValue() === browsedPath, 'browse replaces existing manual path');
  assert.equal(await keyInput.inputValue(), browsedPath);
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
  await form.getByRole('button', { name: '选择私钥', exact: true }).click();
  await page.evaluate(() => window.winshaw.bootstrap());
  assert.equal(await keyInput.inputValue(), browsedPath, 'canceling browse preserves the current path');
  await form.locator('input[type="password"]').fill(passphrase);
  await form.getByRole('button', { name: '保存并连接', exact: true }).click();
  await waitUntil(async () => {
    const connections = (await page.evaluate(() => window.winshaw.bootstrap())).connections;
    const failed = connections.find(item => item.status === 'failed');
    if (failed) throw new Error(`Browsed private key SSH authentication failed: ${failed.error}`);
    return connections.filter(item => item.status === 'ready').length === 2;
  }, 'browsed private key SSH authentication', 35000);
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(item => item.id === saved.id).privateKeyPath, browsedPath, 'the browsed path is persisted');
  assert.deepEqual(errors, []);
  console.log('PASS: editable private key path, blank validation, typed path persistence and encrypted-key SSH, browse replacement/cancel, edit restore and browsed-key SSH');
} finally {
  if (app) {
    const child = app.process();
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      const exited = new Promise(resolve => {
        child.once('exit', resolve);
        timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
      });
      try {
        await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]);
        await exited;
      } finally { clearTimeout(timer); }
    }
  }
  await fixture.close();
  await rm(profile, { recursive: true, force: true });
}
