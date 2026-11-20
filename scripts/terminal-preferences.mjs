import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-terminal-preferences-'));
const artifacts = path.resolve('artifacts');
let app;

try {
  await mkdir(artifacts, { recursive: true });
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || require('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const menu = page.getByRole('button', { name: '应用菜单', exact: true });
  await menu.waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 700));
  const preferences = page.getByRole('dialog', { name: '终端设置', exact: true });
  const wheel = preferences.getByRole('checkbox', { name: '用滚轮发送上下方向键', exact: true });
  const font = preferences.getByLabel('终端字号', { exact: true });
  const settings = () => page.evaluate(async () => (await window.winshaw.bootstrap()).state.settings);
  const nativeCommand = shortcut => app.evaluate(({ BrowserWindow, Menu }, value) => {
    const window = BrowserWindow.getAllWindows()[0];
    const item = Menu.getApplicationMenu().items
      .flatMap(group => group.submenu?.items || [])
      .find(command => command.accelerator === value);
    if (!item) throw new Error(`Missing native accelerator ${value}`);
    item.click(item, window, {});
  }, shortcut);

  await menu.click();
  await page.getByRole('menubar').getByRole('menuitem', { name: '工具', exact: true }).click();
  const entry = page.getByRole('menu', { name: '工具菜单' }).getByRole('menuitem', { name: /终端设置/ });
  assert.equal(await entry.count(), 1, 'The Tools menu exposes terminal preferences');
  await entry.click();
  assert.equal(await wheel.isChecked(), false, 'a new profile defaults to scrolling terminal output');
  await wheel.focus();
  await page.keyboard.press('Space');
  await waitUntil(async () => (await settings()).terminalWheelSendsArrows === true, 'compatible wheel setting');
  await font.selectOption('17');
  await waitUntil(async () => (await settings()).fontSize === 17, 'saved font size');

  for (const [theme, label] of [['light', '浅色'], ['dark', '深色']]) {
    await preferences.getByRole('button', { name: label, exact: true }).click();
    await waitUntil(() => page.evaluate(value => document.documentElement.dataset.theme === value, theme), `${theme} appearance`);
    const geometry = await preferences.evaluate(dialog => {
      const bounds = dialog.getBoundingClientRect();
      const footer = dialog.querySelector('footer').getBoundingClientRect();
      const body = dialog.querySelector('.modal-body');
      return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
        footer.bottom <= bounds.bottom && body.scrollWidth === body.clientWidth;
    });
    assert.ok(geometry, 'all controls and footer fit the minimum window');
    await page.screenshot({ path: path.join(artifacts, `winshaw-terminal-preferences-${theme}.png`) });
  }
  await nativeCommand('CmdOrCtrl+W');
  await preferences.waitFor({ state: 'hidden' });
  assert.equal(page.isClosed(), false);
  assert.equal(await page.getByRole('combobox', { name: '终端字号', exact: true }).inputValue(), '17');
  const address = page.getByLabel('连接地址', { exact: true });
  await address.focus();
  await nativeCommand('CmdOrCtrl+,');
  await preferences.waitFor();
  assert.equal(await wheel.isChecked(), true);
  await nativeCommand('CmdOrCtrl+N');
  await page.keyboard.press('Meta+k');
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.ok(await preferences.evaluate(dialog => dialog.contains(document.activeElement)), 'workspace shortcuts preserve dialog focus');
  await page.keyboard.press('Escape');
  await preferences.waitFor({ state: 'hidden' });
  assert.ok(await address.evaluate(input => input === document.activeElement), 'Escape restores the previous focus');
  await page.reload();
  await menu.waitFor();
  await nativeCommand('CmdOrCtrl+,');
  assert.equal(await wheel.isChecked(), true);
  await wheel.click();
  await waitUntil(async () => !await wheel.isChecked() && (await settings()).terminalWheelSendsArrows === false, 'output scrolling restored');
  await preferences.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  await page.getByRole('dialog', { name: '新建 SSH 会话' }).waitFor();
  await nativeCommand('CmdOrCtrl+,');
  await page.waitForTimeout(100);
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.equal(await preferences.count(), 0, 'preferences must not cover an in-progress dialog');
  assert.deepEqual(errors, []);
  console.log('PASS: terminal preferences entry points, defaults, keyboard, live changes, persistence, compact light/dark layout, and modal focus');
} finally {
  if (app) {
    const child = app.process();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited;
      clearTimeout(timer);
    }
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
