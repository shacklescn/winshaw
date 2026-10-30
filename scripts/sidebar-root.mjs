import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-sidebar-root-'));
const artifacts = path.resolve('artifacts');
let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  await page.evaluate(async () => {
    for (const [name, group, favorite] of [['Production host', '生产环境', true], ['Testing host', '测试环境', false], ['Ungrouped host', '', false]]) {
      await window.winshaw.saveSession({ id: crypto.randomUUID(), name, group, favorite, host: '127.0.0.1', port: 22, username: 'tester', auth: 'agent',
        color: '#6699ff', tags: [], keepalive: 30, remotePath: '.', tunnels: [] });
    }
    for (let index = 1; index <= 12; index++) await window.winshaw.createGroup(`长名称会话分组用于检查省略显示和滚动 ${index}`);
  });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 700));
  const sidebar = page.locator('.sidebar');
  const tree = sidebar.getByRole('region', { name: '会话分组列表', exact: true });
  const root = tree.getByRole('button', { name: '所有会话', exact: true });
  assert.equal(await root.count(), 1, '所有会话 must be an accessible button that collapses the group list');
  assert.equal(await root.getAttribute('aria-expanded'), 'true', 'the root starts expanded');
  const production = tree.locator('.group-heading').filter({ hasText: '生产环境' });
  const groupNames = tree.locator('.group-heading');
  await production.waitFor();
  for (const heading of [root, production]) {
    const geometry = await heading.evaluate(node => {
      const box = node.getBoundingClientRect();
      return { fontSize: parseFloat(getComputedStyle(node).fontSize), height: box.height, width: box.width, sidebarWidth: node.closest('.sidebar').getBoundingClientRect().width };
    });
    assert.ok(geometry.fontSize >= 13.5, `root and group names should be comfortably readable: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.height >= 32 && geometry.width <= geometry.sidebarWidth, `heading hit areas must fit the sidebar: ${JSON.stringify(geometry)}`);
  }
  const lastGroup = groupNames.last();
  await lastGroup.scrollIntoViewIfNeeded();
  assert.equal(await lastGroup.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), true, 'larger group rows remain reachable at the minimum window size');
  await root.scrollIntoViewIfNeeded();
  await production.click();
  assert.equal(await production.getAttribute('aria-expanded'), 'false');
  const search = sidebar.getByLabel('搜索会话', { exact: true });
  await search.fill('host');
  const filters = sidebar.locator('.session-filters');
  const favorites = filters.getByRole('button', { name: /收藏会话/ });
  await favorites.click();
  assert.equal(await groupNames.count(), 1);
  await root.click();
  assert.equal(await root.getAttribute('aria-expanded'), 'false');
  assert.equal(await groupNames.count(), 0, 'collapsing the root hides every group');
  assert.equal(await tree.locator('.session-item').count(), 0, 'collapsed groups expose no sessions');
  const sidebarToggle = page.getByRole('button', { name: '切换会话管理器', exact: true });
  await sidebarToggle.click();
  assert.equal(await sidebar.isVisible(), false);
  await sidebarToggle.click();
  assert.equal(await root.getAttribute('aria-expanded'), 'false', 'hiding and reopening the sidebar preserves the root state');
  assert.equal(await search.inputValue(), 'host', 'root folding preserves the search');
  assert.match(await favorites.getAttribute('class'), /selected/, 'root folding preserves the filter');
  await root.focus();
  await page.keyboard.press('Space');
  assert.equal(await root.getAttribute('aria-expanded'), 'true', 'Space expands the root');
  assert.equal(await production.getAttribute('aria-expanded'), 'false', 'root expansion preserves each group collapse state');
  assert.equal(await tree.locator('.session-item').count(), 0);
  await production.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '会话管理', exact: true });
  await menu.getByRole('menuitem', { name: '在此分组新建会话', exact: true }).click();
  let form = page.getByRole('dialog', { name: '新建 SSH 会话', exact: true });
  assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '生产环境', 'group context actions keep their target');
  await page.keyboard.press('Escape');
  await root.focus();
  await page.keyboard.press('Enter');
  assert.equal(await root.getAttribute('aria-expanded'), 'false', 'Enter collapses the root');
  const backgroundMenu = async () => {
    const box = await tree.boundingBox();
    await tree.click({ button: 'right', position: { x: 4, y: box.height - 4 } });
    await menu.waitFor();
    return menu;
  };
  await backgroundMenu();
  await menu.getByRole('menuitem', { name: '新建会话', exact: true }).click();
  form = page.getByRole('dialog', { name: '新建 SSH 会话', exact: true });
  await form.waitFor();
  assert.equal(await form.getByLabel('分组', { exact: true }).inputValue(), '我的服务器', 'blank-area context actions keep the default group instead of the previous group target');
  await page.keyboard.press('Escape');
  await sidebar.locator('.new-session-button').click();
  await form.waitFor();
  await page.keyboard.press('Escape');
  await sidebar.locator('.sidebar-section-heading').getByRole('button', { name: '导入会话', exact: true }).click();
  await page.getByRole('dialog', { name: '导入会话', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await backgroundMenu();
  await menu.getByRole('menuitem', { name: '导入会话', exact: true }).click();
  await page.getByRole('dialog', { name: '导入会话', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await mkdir(artifacts, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await waitUntil(() => page.evaluate(theme => document.documentElement.dataset.theme === theme, theme), `${theme} theme`);
    assert.equal(await root.getAttribute('aria-expanded'), 'false');
    await page.screenshot({ path: path.join(artifacts, `winshaw-sidebar-collapsed-${theme}.png`) });
    await root.click();
    await search.fill('');
    await filters.getByRole('button', { name: /全部会话/ }).click();
    await production.click();
    await page.screenshot({ path: path.join(artifacts, `winshaw-sidebar-expanded-${theme}.png`) });
    await production.click();
    await root.click();
  }
  assert.deepEqual(errors, []);
  console.log('PASS: readable sidebar groups, root mouse/keyboard folding, preserved search/filter/group state, sidebar reopen, context actions, collapsed create/import and minimum-window themes');
} finally {
  if (app) {
    const child = app.process();
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); });
      try { await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]); await exited; }
      finally { clearTimeout(timer); }
    }
  }
  await rm(profile, { recursive: true, force: true });
}
