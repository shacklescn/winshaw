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
  const connectionActions = page.getByRole('group', { name: '当前连接操作', exact:true });
  const disconnect = connectionActions.getByRole('button', { name: '断开当前连接', exact: true });
  const reconnect = connectionActions.getByRole('button', { name: '重新连接', exact: true });
  const menubar = page.getByRole('menubar', { name:'应用菜单分组' });
  assert.equal(await disconnect.count(), 1, 'disconnect stays visible beside the application menu even without a tab');
  assert.equal(await reconnect.count(), 1, 'reconnect has its own persistent toolbar action');
  assert.equal(await disconnect.isDisabled(), true); assert.equal(await reconnect.isDisabled(), true);
  const session = await page.evaluate(value => window.winshaw.saveSession(value), { id: crypto.randomUUID(), name: '工具栏验收', group: '本机测试', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
  const initial = await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: fixture.password });
  await waitUntil(() => disconnect.isEnabled(), 'connected toolbar');
  await page.locator('.sidebar .session-item').getByRole('img', { name: 'Ubuntu', exact: true }).waitFor();
  const menuBox = await menubar.getByRole('menuitem', { name:'帮助',exact:true }).boundingBox();
  const disconnectBox = await disconnect.boundingBox(), reconnectBox = await reconnect.boundingBox();
  assert.ok(disconnectBox.x >= menuBox.x + menuBox.width - 1 && reconnectBox.x >= disconnectBox.x + disconnectBox.width - 1,
    'disconnect and reconnect follow the application menu');
  for (const actionBox of [disconnectBox, reconnectBox])
    assert.ok(Math.abs(actionBox.y + actionBox.height / 2 - menuBox.y - menuBox.height / 2) < 2, 'connection actions stay on the menu row');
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
  const chromeBox = await page.locator('.desktop-chrome').boundingBox();
  for (const button of await toolbar.locator('button').all()) {
    if (!await button.isVisible()) continue;
    const box = await button.boundingBox();
    assert.ok(box.x >= chromeBox.x - 1 && box.x + box.width <= chromeBox.x + chromeBox.width + 1,
      'toolbar stays inside the shared menu row when AI is open');
  }
  await toolbar.getByRole('button', { name: '最大化终端', exact: true }).click();
  await waitUntil(() => page.locator('.sidebar').isHidden(), 'maximized terminal hides sidebar');
  await menubar.getByRole('menuitem', { name:'帮助',exact:true }).click();
  await page.getByRole('menu', { name:'帮助菜单' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('complementary', { name: 'AI 助手', exact: true }).isVisible(), false);
  const after = await pane.boundingBox(); assert.ok(after.width > before.width && after.height > before.height, 'maximized terminal gains width and height');
  await pane.locator('.xterm-screen').click(); await page.keyboard.type('echo maximized-terminal'); await page.keyboard.press('Enter');
  await toolbar.getByRole('button', { name: '还原终端', exact: true }).click();
  await waitUntil(() => page.locator('.sidebar').isVisible(), 'restore sidebar');
  assert.equal(await page.getByRole('complementary', { name: 'AI 助手', exact: true }).isVisible(), true, 'restore preserves the prior AI layout');
  const restored = await pane.boundingBox(); assert.ok(Math.abs(restored.width - before.width) < 4);
  for (const [group, command] of [['窗口', '显示会话管理器'], ['工具', 'AI 助手']]) {
    await toolbar.getByRole('button', {name:'最大化终端',exact:true}).click();
    await menubar.getByRole('menuitem', {name:group,exact:true}).click();
    await page.getByRole('menu', {name:`${group}菜单`}).getByRole('menuitem', {name:command,exact:true}).click();
    await toolbar.getByRole('button', {name:'最大化终端',exact:true}).waitFor();
    if (group === '窗口') await page.locator('.sidebar').waitFor();
    else await page.getByRole('complementary', {name:'AI 助手',exact:true}).waitFor();
  }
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
  const readyTab = page.locator('.connection-tab').filter({ has:page.locator('.status-dot.ready') });
  await waitUntil(async () => await readyTab.count() === 1, 'disconnected tab status reaches the renderer');
  await readyTab.locator('.tab-select').click();
  const artifacts = path.resolve('artifacts'); await mkdir(artifacts, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1060, 700));
    await waitUntil(() => page.evaluate(theme => document.documentElement.dataset.theme === theme, theme), 'theme');
    for (const name of ['断开当前连接', '重新连接', '增大终端字号', '减小终端字号', '最大化终端']) {
      const box = await page.getByRole('button', { name, exact: true }).boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= 1060, `${name} fits minimum window`);
    }
    for (const item of await menubar.getByRole('menuitem').all()) {
      await item.click({trial:true,timeout:2000});
      assert.ok(await item.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth;
      }), 'all menu groups fit the minimum window');
    }
    await page.screenshot({ path: path.join(artifacts, `winshaw-workspace-controls-${theme}.png`) });
    await menubar.getByRole('menuitem', { name:'工具',exact:true }).click();
    const popup = page.getByRole('menu', { name:'工具菜单' });
    assert.ok(await popup.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return bounds.bottom <= innerHeight && bounds.right <= innerWidth && bounds.left >= 0;
    }), 'menu commands fit the minimum window');
    for (const command of await popup.getByRole('menuitem').all()) {
      if (await command.isEnabled()) await command.click({trial:true,timeout:2000});
    }
    await popup.getByRole('menuitem', {name:/终端设置/}).hover();
    await page.screenshot({ path: path.join(artifacts, `winshaw-0.4.3-session-menubar-${theme}.png`) });
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', {name:'AI 助手',exact:true}).click();
  await page.getByRole('button', {name:'模型设置',exact:true}).click();
  await page.getByRole('dialog', {name:'模型设置',exact:true}).waitFor();
  const fileGroup = menubar.getByRole('menuitem', {name:'文件',exact:true});
  assert.ok(await fileGroup.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const top = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    const backdrop = document.querySelector('[role="dialog"][aria-label="模型设置"]').closest('.modal-backdrop');
    return backdrop.contains(top);
  }), 'the model settings dialog covers the menu row at the minimum window size');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', {name:'模型设置',exact:true}).waitFor({state:'hidden'});
  await fileGroup.click();
  await page.getByRole('menu', {name:'文件菜单'}).waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log('PASS: persistent connection actions beside menu, actual disconnect/reconnect, font buttons, maximized terminal gains space and preserves SSH/layout, minimum-window themes');
} finally {
  if (app) { const child = app.process(); if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await exited; clearTimeout(timer); } }
  await fixture.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
