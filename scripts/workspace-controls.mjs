import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-workspace-controls-'));
const fixture = await startTestServer({ exec: { stdout: 'Linux\nID=ubuntu\n' } });
let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' } });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const toolbar = page.locator('.workspace-toolbar');
  const disconnect = toolbar.getByRole('button', { name: '断开当前连接', exact: true });
  const reconnect = toolbar.getByRole('button', { name: '重新连接', exact: true });
  assert.equal(await disconnect.count(), 1, 'disconnect stays visible beside the application menu even without a tab');
  assert.equal(await reconnect.count(), 1, 'reconnect has its own persistent toolbar action');
  assert.equal(await disconnect.isDisabled(), true); assert.equal(await reconnect.isDisabled(), true);
  const session = await page.evaluate(value => window.winshaw.saveSession(value), { id: crypto.randomUUID(), name: '工具栏验收', group: '本机测试', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
  const initial = await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: fixture.password });
  await waitUntil(() => disconnect.isEnabled(), 'connected toolbar');
  await page.locator('.sidebar .session-item').getByRole('img', { name: 'Ubuntu', exact: true }).waitFor();
  const menuBox = await page.getByRole('button', { name: '应用菜单', exact: true }).boundingBox();
  const disconnectBox = await disconnect.boundingBox(), reconnectBox = await reconnect.boundingBox();
  assert.ok(disconnectBox.x >= menuBox.x + menuBox.width && reconnectBox.x > disconnectBox.x, 'disconnect and reconnect are immediately right of the application menu');
  await disconnect.click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.find(item => item.id === initial.id)?.status === 'disconnected', 'toolbar disconnect');
  assert.equal(await page.locator('.connection-tab').count(), 1, 'disconnect keeps the tab and terminal buffer');
  await waitUntil(async () => await disconnect.isDisabled() && await reconnect.isEnabled(), 'offline toolbar actions');
  await reconnect.click();
  const auth = page.getByRole('dialog', { name: '连接认证', exact: true });
  await auth.locator('input[type="password"]').fill(fixture.password); await auth.getByRole('button', { name: '连接服务器', exact: true }).click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.some(item => item.id !== initial.id && item.status === 'ready'), 'toolbar reconnect authenticates');
  await waitUntil(() => reconnect.isDisabled(), 'new connection reached toolbar');
  assert.equal(await page.locator('.connection-tab').count(), 1, 'reconnect reuses the current tab instead of accumulating offline tabs');
  const increase = toolbar.getByRole('button', { name: '增大终端字号', exact: true });
  const decrease = toolbar.getByRole('button', { name: '减小终端字号', exact: true });
  const font = () => page.evaluate(async () => (await window.winshaw.bootstrap()).state.settings.fontSize);
  const originalSize = await font();
  await increase.click(); await increase.click(); await waitUntil(async () => await font() === originalSize + 2, 'font increases serially');
  await decrease.click(); await waitUntil(async () => await font() === originalSize + 1, 'font decreases');
  await page.getByRole('button', { name: 'AI 助手', exact: true }).click();
  const pane = page.locator('.terminal-pane').filter({ visible: true }).last();
  const before = await pane.boundingBox();
  const workspaceBox = await page.locator('.main-workspace').boundingBox();
  for (const button of await toolbar.locator('button').all()) {
    if (!await button.isVisible()) continue;
    const box = await button.boundingBox();
    assert.ok(box.x + box.width <= workspaceBox.x + workspaceBox.width + 1, 'toolbar remains inside the workspace when AI is open');
  }
  await toolbar.getByRole('button', { name: '最大化终端', exact: true }).click();
  await waitUntil(() => page.locator('.sidebar').isHidden(), 'maximized terminal hides sidebar');
  assert.equal(await page.getByRole('complementary', { name: 'AI 助手', exact: true }).isVisible(), false);
  const after = await pane.boundingBox(); assert.ok(after.width > before.width && after.height > before.height, 'maximized terminal gains width and height');
  await pane.locator('.xterm-screen').click(); await page.keyboard.type('echo maximized-terminal'); await page.keyboard.press('Enter');
  await toolbar.getByRole('button', { name: '还原终端', exact: true }).click();
  await waitUntil(() => page.locator('.sidebar').isVisible(), 'restore sidebar');
  assert.equal(await page.getByRole('complementary', { name: 'AI 助手', exact: true }).isVisible(), true, 'restore preserves the prior AI layout');
  const restored = await pane.boundingBox(); assert.ok(Math.abs(restored.width - before.width) < 4);
  await page.getByRole('button', { name: '关闭 AI 助手', exact: true }).click();
  const beforeSplit = (await page.evaluate(() => window.winshaw.bootstrap())).connections.find(item => item.status === 'ready');
  const other = await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: fixture.password });
  await toolbar.getByRole('button', { name: '双终端分屏', exact: true }).click();
  await page.getByRole('dialog').locator('.split-option').filter({ has: page.locator('.status-dot.ready') }).first().click();
  const visiblePanes = page.locator('.terminal-pane').filter({ visible: true });
  await waitUntil(async () => await visiblePanes.count() === 2, 'two split terminals');
  await visiblePanes.last().locator('.xterm-screen').click();
  await disconnect.click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.find(item => item.id === beforeSplit.id)?.status === 'disconnected', 'toolbar acts on focused split pane');
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).connections.find(item => item.id === other.id)?.status, 'ready', 'unfocused split remains connected');
  await reconnect.click();
  await auth.locator('input[type="password"]').fill(fixture.password); await auth.getByRole('button', { name: '连接服务器', exact: true }).click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.filter(item => item.status === 'ready').length === 2, 'focused split reconnect');
  assert.equal(await page.locator('.connection-tab').count(), 2);
  assert.equal(await visiblePanes.count(), 2, 'reconnecting one side preserves split layout');
  await toolbar.getByRole('button', { name: '结束分屏', exact: true }).click();
  await disconnect.click();
  await waitUntil(async () => (await page.evaluate(() => window.winshaw.bootstrap())).connections.find(item => item.id === other.id)?.status === 'disconnected', 'after ending split the toolbar acts on the visible terminal', 2500);
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).connections.filter(item => item.status === 'ready').length, 1, 'the now-hidden other terminal remains connected');
  const artifacts = path.resolve('artifacts'); await mkdir(artifacts, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1060, 700));
    await waitUntil(() => page.evaluate(theme => document.documentElement.dataset.theme === theme, theme), 'theme');
    for (const name of ['断开当前连接', '重新连接', '增大终端字号', '减小终端字号', '最大化终端']) {
      const box = await toolbar.getByRole('button', { name, exact: true }).boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= 1060, `${name} fits minimum window`);
    }
    await page.screenshot({ path: path.join(artifacts, `winshaw-workspace-controls-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log('PASS: persistent connection actions beside menu, actual disconnect/reconnect, font buttons, maximized terminal gains space and preserves SSH/layout, minimum-window themes');
} finally {
  if (app) { const child = app.process(); if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await exited; clearTimeout(timer); } }
  await fixture.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
