import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-groups-'));
const scenario = process.env.WINSHAW_GROUPS_SCENARIO || 'all';
let app;
const launch = async () => {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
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
  await page.evaluate(async () => {
    for (const [name, group] of [['Production host', '生产环境'], ['Test host', '测试环境'], ['Ungrouped host', ''], ['Named ungrouped host', '未分组']]) {
      await window.winshaw.saveSession({ id: crypto.randomUUID(), name, group, host: '127.0.0.1', port: 22, username: 'tester', auth: 'agent',
        favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '.', tunnels: [] });
    }
  });
  const newForm = async () => { await page.getByRole('button', { name: '新建会话', exact: true }).first().click(); return page.getByRole('dialog', { name: '新建 SSH 会话' }); };
  const fillForm = async (form, name) => { await form.getByLabel('会话名称', { exact: true }).fill(name); await form.getByLabel('主机地址', { exact: true }).fill('127.0.0.1'); await form.getByLabel('用户名', { exact: true }).fill('tester'); };
  if (scenario !== 'context') {
    await page.getByLabel('搜索会话', { exact: true }).fill('Production');
    await page.getByRole('button', { name: '切换会话管理器', exact: true }).click();
    await page.getByRole('button', { name: '切换会话管理器', exact: true }).click();
    assert.equal(await page.getByLabel('搜索会话', { exact: true }).inputValue(), 'Production', 'hiding the sidebar must preserve its search and filters');
    let form = await newForm(); await fillForm(form, '鼠标选择分组');
    await form.getByLabel('分组', { exact: true }).click();
    const list = form.getByRole('listbox', { name: '可选分组' });
    await list.waitFor({ timeout: 2000 });
    await mkdir(path.resolve('artifacts'), { recursive: true }); await page.screenshot({ path: path.resolve('artifacts/winshaw-group-picker-light.png') });
    await list.getByRole('option', { name: '测试环境', exact: true }).click();
    assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '测试环境', 'clicking must select an existing group hidden by sidebar search');
    await form.getByRole('button', { name: '选择分组', exact: true }).click();
    await list.getByRole('option', { name: '生产环境', exact: true }).waitFor();
    await page.keyboard.press('Escape'); assert.equal(await form.isVisible(), true, 'Escape closes the dropdown before its dialog');
    await form.getByRole('button', { name: '保存会话', exact: true }).click(); await form.waitFor({ state: 'hidden' });
    assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(s => s.name === '鼠标选择分组').group, '测试环境');
    await page.getByLabel('搜索会话', { exact: true }).fill('');
    form = await newForm(); await fillForm(form, '输入新分组');
    await form.getByLabel('分组', { exact: true }).fill('手动新分组');
    await form.getByRole('button', { name: '保存会话', exact: true }).click(); await form.waitFor({ state: 'hidden' });
    assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(s => s.name === '输入新分组').group, '手动新分组');
    form = await newForm(); await fillForm(form, '键盘选择不会提交');
    const count = (await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.length;
    await form.getByLabel('分组', { exact: true }).focus(); await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '', 'keyboard selection can choose the virtual ungrouped value');
    assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.length, count, 'Enter selecting a group must not submit the session');
    await form.getByRole('button', { name: '选择分组', exact: true }).click();
    await form.getByLabel('分组', { exact: true }).evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })));
    assert.equal(await form.getByRole('listbox').isVisible(), true, 'IME confirmation must not select or close the group dropdown');
    await form.getByLabel('会话名称', { exact: true }).click(); await form.getByRole('listbox').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.evaluate(async () => { for (let i = 1; i <= 16; i++) await window.winshaw.createGroup(`可滚动分组 ${i}`); });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 700));
    form = await newForm(); await form.getByRole('button', { name: '选择分组', exact: true }).click();
    const lastOption = form.getByRole('option', { name: '可滚动分组 16', exact: true }); await lastOption.scrollIntoViewIfNeeded();
    assert.equal(await lastOption.evaluate(node => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true, 'a scrolled dropdown option must not be clipped by the modal');
    await lastOption.click(); assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '可滚动分组 16');
    await page.keyboard.press('Escape');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 940));
  }
  if (scenario !== 'picker') {
    const backgroundMenu = async () => { const tree = page.locator('.session-tree'); await tree.evaluate(node => { node.scrollTop = node.scrollHeight; }); const box = await tree.boundingBox(); await tree.click({ button: 'right', position: { x: 4, y: box.height - 3 } }); return page.getByRole('menu', { name: '会话管理' }); };
    let menu = await backgroundMenu(); await menu.waitFor({ timeout: 2000 });
    await menu.getByRole('menuitem', { name: '新建会话', exact: true }).click();
    await page.getByRole('dialog', { name: '新建 SSH 会话' }).waitFor(); await page.keyboard.press('Escape');
    menu = await backgroundMenu(); await menu.getByRole('menuitem', { name: '新建目录（分组）', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: '新建分组', exact: true });
    await dialog.getByLabel('分组名称', { exact: true }).fill('空目录');
    await dialog.getByRole('button', { name: '创建分组', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await page.locator('.group-heading').filter({ hasText: '空目录' }).waitFor();
    await close(); page = await launch();
    await page.locator('.group-heading').filter({ hasText: '空目录' }).waitFor();
    assert.ok((await page.evaluate(() => window.winshaw.bootstrap())).state.groups.includes('空目录'), 'empty groups survive app restart');
    await page.locator('.group-heading').filter({ hasText: '生产环境' }).click({ button: 'right' });
    menu = page.getByRole('menu', { name: '会话管理' });
    await menu.getByRole('menuitem', { name: '在此分组新建会话', exact: true }).click();
    const form = page.getByRole('dialog', { name: '新建 SSH 会话' });
    assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '生产环境'); await page.keyboard.press('Escape');
    await page.locator('.group-heading').filter({ hasText: '生产环境' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名分组', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '重命名分组', exact: true });
    await dialog.getByLabel('分组名称', { exact: true }).fill('生产改名');
    await dialog.getByRole('button', { name: '保存名称', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.sessions.find(s => s.name === 'Production host').group, '生产改名');
    await page.locator('.group-heading').filter({ hasText: '生产改名' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除分组', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '删除分组？', exact: true });
    await dialog.getByRole('button', { name: '删除分组', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const state = (await page.evaluate(() => window.winshaw.bootstrap())).state;
    assert.equal(state.sessions.find(s => s.name === 'Production host').group, '', 'deleting a group keeps its sessions');
    assert.equal(state.groups.includes('生产改名'), false);
    assert.equal(state.sessions.find(s => s.name === 'Named ungrouped host').group, '未分组', 'a real group named 未分组 is not the empty group');
    await page.locator('.session-item').filter({ hasText: 'Production host' }).click({ button: 'right' });
    await page.getByRole('dialog', { name: 'Production host', exact: true }).waitFor();
    assert.equal(await page.getByRole('menu', { name: '会话管理' }).count(), 0, 'session right-click must not bubble into the background menu'); await page.keyboard.press('Escape');
    menu = await backgroundMenu(); await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' });
    menu = await backgroundMenu(); await page.locator('.titlebar-name').click(); await menu.waitFor({ state: 'hidden' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 700));
    menu = await backgroundMenu();
    const geometry = await menu.evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight }; });
    assert.ok(geometry.x >= 0 && geometry.y >= 0 && geometry.right <= geometry.width && geometry.bottom <= geometry.height, JSON.stringify(geometry));
    await mkdir(path.resolve('artifacts'), { recursive: true }); await page.screenshot({ path: path.resolve('artifacts/winshaw-session-groups.png') });
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
    menu = await backgroundMenu(); await page.screenshot({ path: path.resolve('artifacts/winshaw-session-groups-dark.png') });
  }
  console.log(scenario === 'all' ? 'PASS: session groups, click/keyboard/IME selection, typed groups, context actions, empty-group restart and non-destructive group management' : `PASS: session group focused scenario (${scenario})`);
} finally { await close(); await rm(profile, { recursive: true, force: true }); }
