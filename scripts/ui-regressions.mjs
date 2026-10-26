import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const fixtures = await Promise.all([startTestServer(), startTestServer()]);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-ui-regressions-'));
const local = path.join(profile, 'local');
const otherLocal = path.join(profile, 'other-local');
await mkdir(local); await mkdir(otherLocal);
await writeFile(path.join(otherLocal, 'other-local.txt'), 'other local directory');
await writeFile(path.join(local, 'local.txt'), 'local selection');
for (const [index, fixture] of fixtures.entries()) {
  await mkdir(path.join(fixture.root, 'sub'));
  await writeFile(path.join(fixture.root, 'sub', `sub-${index}.txt`), `sub ${index}`);
  for (const name of ['shared.txt', 'mutate.txt', 'edit.txt']) await writeFile(path.join(fixture.root, name), `server ${index}\n`);
  await writeFile(path.join(fixture.root, `only-${index}.txt`), `server ${index}`);
}
let app;
const errors = [];
try {
  app = await electron.launch({ executablePath: require('electron'), args: ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  await app.evaluate(({ dialog, ipcMain }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    // Delay real SFTP replies at the IPC boundary; no renderer or filesystem mocks.
    const original = ipcMain._invokeHandlers.get('winshaw:listFiles');
    if (!original) throw new Error('Cannot install real listFiles response gate');
    globalThis.uiRegressionGate = { hold: undefined, releases: [], calls: [] };
    ipcMain.removeHandler('winshaw:listFiles');
    ipcMain.handle('winshaw:listFiles', async (event, location) => {
      const result = await original(event, location);
      const gate = globalThis.uiRegressionGate;
      gate.calls.push(location);
      if (gate.hold && location.connectionId === gate.hold.connectionId && location.path === gate.hold.path) {
        await new Promise(resolve => gate.releases.push(resolve));
      }
      return result;
    });
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const ids = [];
  for (const [index, fixture] of fixtures.entries()) {
    const connection = await page.evaluate(async ({ fixture, index }) => {
      const session = { id: `ui-server-${index}`, name: `UI server ${index}`, host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', group: '', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] };
      await window.winshaw.saveSession(session);
      return window.winshaw.connect(session.id, { password: fixture.password });
    }, { fixture: { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password }, index });
    ids.push(connection.id);
    await waitUntil(()=>page.evaluate(async id => (await window.winshaw.bootstrap()).connections.some(item => item.id === id && item.status === 'ready'), connection.id),'UI fixture connection ready');
  }
  await page.locator('.workspace-switch button').nth(1).click();
  const pane = page.locator('.file-pane').nth(1);
  const localPane = page.locator('.file-pane').nth(0);
  const row = name => pane.getByRole('row').filter({ hasText: name });
  const download = page.getByRole('button', { name: /^下载选中/ });
  const upload = page.getByRole('button', { name: /^上传选中/ });
  const selectTab = async index => {
    await page.locator('.tab-select').filter({ hasText: `UI server ${index}` }).click();
  };
  // Programmatic native DOM click permits a connection change behind an open modal.
  const switchBehindDialog = index => page.evaluate(index => [...document.querySelectorAll('.tab-select')].find(button => button.textContent.includes(`UI server ${index}`)).click(), index);
  const hold = (index, directory) => app.evaluate((_, { id, directory }) => { globalThis.uiRegressionGate.hold = { connectionId: id, path: directory }; }, { id: ids[index], directory });
  const release = () => app.evaluate(() => { const gate = globalThis.uiRegressionGate; gate.hold = undefined; for (const resolve of gate.releases.splice(0)) resolve(); });
  const waitHeld = async () => {
    for (let index = 0; index < 500; index++) {
      if (await app.evaluate(() => globalThis.uiRegressionGate.releases.length > 0)) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error('Real SFTP reply never reached gate');
  };
  const waitListing = async index => { await row(`only-${index}.txt`).waitFor(); await page.waitForFunction(() => !document.querySelectorAll('.file-pane')[1].querySelector('input[aria-label="远端路径"]').disabled); };
  await localPane.getByLabel('本地路径', { exact: true }).fill(local);
  await localPane.getByLabel('本地路径', { exact: true }).press('Enter');
  await localPane.getByRole('row').filter({ hasText: 'local.txt' }).waitFor();
  await selectTab(0); await waitListing(0);
  // Create history on A and select both panes before switching into B's delayed reply.
  await row('sub').dblclick();
  await row('sub-0.txt').waitFor();
  await pane.getByLabel('远端路径', { exact: true }).fill('/');
  await pane.getByLabel('远端路径', { exact: true }).press('Enter');
  await waitListing(0);
  assert.equal(await pane.getByRole('button', { name: '返回上一目录', exact: true }).isDisabled(), false);
  await row('shared.txt').click();
  await localPane.getByRole('row').filter({ hasText: 'local.txt' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.transfer-toolbar button')].filter(button => /上传选中|下载选中/.test(button.textContent)).every(button => !button.disabled));
  assert.equal(await download.isEnabled(), true);
  assert.equal(await upload.isEnabled(), true);
  await hold(1, '/'); await selectTab(1); await waitHeld();
  assert.equal(await pane.getByRole('row').count(), 0, 'A rows disappear while B loads');
  for (const name of ['新建文件夹', '重命名选中文件', '删除选中文件', '修改权限', '返回上一目录']) assert.equal(await pane.getByRole('button', { name, exact: true }).isDisabled(), true, `${name} disabled across host switch`);
  assert.equal(await download.isDisabled(), true, 'old remote selection cannot download');
  assert.equal(await upload.isDisabled(), true, 'upload has no loaded canonical B destination');
  // Returning to A while B is delayed must discard the eventual stale B response.
  await selectTab(0); await waitListing(0); await release();
  await page.waitForTimeout(100);
  assert.equal(await row('only-1.txt').count(), 0);
  await row('only-0.txt').waitFor();
  console.log('ui regressions: host identity, loading controls, toolbar selection, history, stale reply');

  await row('shared.txt').click();
  await hold(0, '/sub'); await row('sub').dblclick(); await waitHeld();
  assert.equal(await pane.getByRole('row').count(), 0, 'same-host navigation removes old rows');
  assert.equal(await download.isDisabled(), true);
  assert.equal(await pane.getByRole('button', { name: '删除选中文件', exact: true }).isDisabled(), true);
  await release(); await row('sub-0.txt').waitFor();
  await pane.getByLabel('远端路径', { exact: true }).fill('/'); await pane.getByLabel('远端路径', { exact: true }).press('Enter'); await waitListing(0);
  console.log('ui regressions: same-host path identity');

  // Local path transitions must also invalidate selected sources and download destinations.
  await row('shared.txt').click();
  await hold(-1, otherLocal);
  await localPane.getByLabel('本地路径', { exact: true }).fill(otherLocal);
  await localPane.getByLabel('本地路径', { exact: true }).press('Enter'); await waitHeld();
  assert.equal(await localPane.getByRole('row').count(), 0);
  assert.equal(await upload.isDisabled(), true);
  assert.equal(await download.isDisabled(), true);
  await release(); await localPane.getByRole('row').filter({ hasText: 'other-local.txt' }).waitFor();
  await localPane.getByLabel('本地路径', { exact: true }).fill(local);
  await localPane.getByLabel('本地路径', { exact: true }).press('Enter');
  await localPane.getByRole('row').filter({ hasText: 'local.txt' }).waitFor();
  // A failed listing remains recoverable through ordinary path navigation.
  await pane.getByLabel('远端路径', { exact: true }).fill('/does-not-exist');
  await pane.getByLabel('远端路径', { exact: true }).press('Enter');
  await pane.getByRole('alert').waitFor();
  assert.equal(await pane.getByRole('row').count(), 0);
  assert.equal(await pane.getByRole('button', { name: '新建文件夹', exact: true }).isDisabled(), true);
  await pane.getByLabel('远端路径', { exact: true }).fill('/');
  await pane.getByLabel('远端路径', { exact: true }).press('Enter'); await waitListing(0);
  console.log('ui regressions: local selection/destination identity and error recovery');

  // A mutation created from A remains bound to A after the active tab changes.
  await row('mutate.txt').click(); await pane.getByRole('button', { name: '重命名选中文件', exact: true }).click();
  let modal = page.getByRole('dialog');
  await switchBehindDialog(1);
  assert.ok((await modal.innerText()).includes('UI server 0'));
  await modal.getByRole('textbox').fill('renamed.txt'); await modal.getByRole('button', { name: '确认', exact: true }).click();
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await readFile(path.join(fixtures[0].root, 'renamed.txt'), 'utf8'), 'server 0\n');
  assert.equal(await readFile(path.join(fixtures[1].root, 'mutate.txt'), 'utf8'), 'server 1\n');

  await selectTab(0); await waitListing(0); await row('shared.txt').click(); await download.click();
  modal = page.getByRole('dialog'); await switchBehindDialog(1);
  assert.ok((await modal.innerText()).includes('UI server 0'));
  await modal.getByRole('button', { name: '加入传输队列', exact: true }).click(); await modal.waitFor({ state: 'hidden' });
  await waitUntil(()=>page.evaluate(async () => (await window.winshaw.bootstrap()).transfers.some(task => task.status === 'completed')),'UI fixture transfer completed');
  assert.equal(await readFile(path.join(local, 'shared.txt'), 'utf8'), 'server 0\n', 'captured transfer reads A');
  const tasks = await page.evaluate(() => window.winshaw.bootstrap()).then(boot => boot.transfers);
  assert.equal(tasks[0].source.connectionId, ids[0]);
  console.log('ui regressions: mutation and transfer dialogs retain captured host');

  await selectTab(0); await waitListing(0); await row('edit.txt').dblclick();
  modal = page.getByRole('dialog'); await modal.locator('textarea').waitFor(); await switchBehindDialog(1);
  assert.ok((await modal.innerText()).includes('UI server 0'));
  await modal.locator('textarea').fill('edited A\n');
  assert.equal(await modal.getByRole('button', { name: '保存到服务器', exact: true }).isDisabled(), true);
  await switchBehindDialog(0); await modal.getByRole('button', { name: '保存到服务器', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.modal-header')?.textContent.includes('未保存'));
  await modal.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await readFile(path.join(fixtures[0].root, 'edit.txt'), 'utf8'), 'edited A\n');
  assert.equal(await readFile(path.join(fixtures[1].root, 'edit.txt'), 'utf8'), 'server 1\n');
  console.log('ui regressions: editor remains bound and labelled after tab change');

  // Remove via direct API, independently of App's optimistic UI control wrapper.
  await page.evaluate(id => window.winshaw.controlTransfer(id, 'remove'), tasks[0].id);
  await page.waitForFunction(() => document.querySelectorAll('.transfer-row').length === 0);
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).transfers.length, 0);
  await page.evaluate(({ id, local }) => window.winshaw.enqueueTransfer({ source: { side: 'remote', connectionId: id, path: '/shared.txt' }, destination: { side: 'local', path: `${local}/clear.txt` }, conflict: 'skip' }), { id: ids[0], local });
  await page.getByRole('button', { name: '清除已结束', exact: true }).waitFor();
  await page.getByRole('button', { name: '清除已结束', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.transfer-row').length === 0);
  assert.deepEqual(errors, [], 'no renderer exceptions');
  console.log('PASS: real Electron UI/SFTP host and path race guards, bound mutation/transfer/editor dialogs, transfer removal event and queue clear');
} finally {
  if (app) {
    const child = app.process();
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    if (child.exitCode === null) await new Promise(resolve => { const timer = setTimeout(() => { child.kill('SIGTERM'); resolve(); }, 5000); child.once('exit', () => { clearTimeout(timer); resolve(); }); });
  }
  await Promise.all(fixtures.map(fixture => fixture.close()));
  await rm(profile, { recursive: true, force: true });
}
