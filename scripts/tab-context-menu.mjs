import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-tab-menu-'));
let authCount = 0;
const server = await startTestServer({ onAuth: () => authCount++ });
let app;
try {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || require('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' },
    timeout: 30000,
  });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const tabs = () => page.locator('.connection-tab');
  const tabMenu = () => page.getByRole('menu', { name: '标签操作', exact: true });

  // 1. Local shell tab: '+' opens bash local shell; right-click offers duplicate, disconnect/reconnect, close and properties.
  await page.getByLabel('新建本地终端 ⌘T').click();
  await tabs().filter({ hasText: '本地Shell' }).first().waitFor();
  await tabs().first().click({ button: 'right' });
  await tabMenu().waitFor();
  assert.equal(await tabMenu().getByRole('menuitem', { name: '复制 SSH 渠道', exact: true }).count(), 0, 'local shell tab must not show SSH channel duplication');
  assert.equal(await tabMenu().getByRole('menuitem', { name: '重新连接', exact: true }).isDisabled(), true);
  assert.equal(await tabMenu().getByRole('menuitem', { name: '关闭其他标签', exact: true }).isDisabled(), true);
  assert.equal(await tabMenu().getByRole('menuitem', { name: '关闭右侧标签', exact: true }).isDisabled(), true);

  // Properties on local shell opens Terminal Preferences.
  await tabMenu().getByRole('menuitem', { name: '属性', exact: true }).click();
  const prefs = page.getByRole('dialog', { name: '终端设置', exact: true });
  await prefs.waitFor();
  await page.keyboard.press('Escape');
  await prefs.waitFor({ state: 'hidden' });

  // Duplicate session on local shell opens a second local tab.
  await tabs().first().click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '复制会话', exact: true }).click();
  await waitUntil(async () => (await tabs().count()) === 2, 'duplicate local shell tab');

  // Disconnect and reconnect local tab in place via right-click menu.
  await tabs().nth(1).click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '断开连接', exact: true }).click();
  await waitUntil(async () => await tabs().nth(1).locator('.status-dot.disconnected').count() === 1, 'local tab disconnected');
  await tabs().nth(1).click({ button: 'right' });
  assert.equal(await tabMenu().getByRole('menuitem', { name: '重新连接', exact: true }).isEnabled(), true);
  await tabMenu().getByRole('menuitem', { name: '重新连接', exact: true }).click();
  await waitUntil(async () => await tabs().nth(1).locator('.status-dot.ready').count() === 1, 'local tab reconnected');
  assert.equal(await tabs().count(), 2, 'reconnecting local tab replaces in place');

  // 2. SSH tab with UNSAVED password: verify Duplicate SSH Channel skips auth, Duplicate Session prompts auth, and Properties opens SessionForm.
  const unsavedId = await page.evaluate(async fixture => {
    const session = await window.winshaw.saveSession({
      id: crypto.randomUUID(), name: 'UnsavedHost', group: '右键测试', host: fixture.host, port: fixture.port,
      username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: []
    });
    await window.winshaw.connect(session.id, { password: fixture.password });
    return session.id;
  }, { host: server.host, port: server.port, username: server.username, password: server.password });
  await waitUntil(async () => (await tabs().filter({ hasText: 'UnsavedHost' }).count()) === 1, 'SSH tab opened');
  const authBeforeDupChannel = authCount;

  // Right-click SSH tab -> Duplicate SSH Channel (no password prompt, no extra server authentication!).
  await tabs().filter({ hasText: 'UnsavedHost' }).first().click({ button: 'right' });
  await tabMenu().waitFor();
  assert.equal(await tabMenu().getByRole('menuitem', { name: '复制 SSH 渠道', exact: true }).isEnabled(), true);
  await tabMenu().getByRole('menuitem', { name: '复制 SSH 渠道', exact: true }).click();
  await waitUntil(async () => (await tabs().filter({ hasText: 'UnsavedHost' }).count()) === 2, 'duplicated SSH channel tab');
  await waitUntil(async () => (await tabs().filter({ hasText: 'UnsavedHost' }).nth(1).locator('.status-dot.ready').count()) === 1, 'duplicated SSH channel ready');
  assert.equal(authCount, authBeforeDupChannel, 'Duplicate SSH Channel must reuse live SSH transport without re-authenticating');

  // Close the original SSH tab and verify the duplicated channel tab stays alive and accepts shell input.
  await tabs().filter({ hasText: 'UnsavedHost' }).first().click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '关闭标签', exact: true }).click();
  await waitUntil(async () => (await tabs().filter({ hasText: 'UnsavedHost' }).count()) === 1, 'original SSH tab closed');
  assert.equal(await tabs().filter({ hasText: 'UnsavedHost' }).first().locator('.status-dot.ready').count(), 1);
  await page.locator('.terminal-pane:visible .xterm-screen').first().click();
  await page.keyboard.type('echo dup-channel-alive\n');
  await waitUntil(async () => ((await page.locator('.terminal-pane:visible .xterm-rows').first().textContent()) || '').includes('dup-channel-alive'), 'duplicated channel runs commands after sibling closes');

  // Right-click on the terminal session header bar (.terminal-pane-label) -> Properties opens Edit Session dialog!
  await page.locator('.terminal-pane:visible .terminal-pane-label').first().click({ button: 'right' });
  await tabMenu().waitFor();
  await tabMenu().getByRole('menuitem', { name: '属性', exact: true }).click();
  const form = page.getByRole('dialog', { name: '编辑会话', exact: true });
  await form.waitFor();
  assert.equal(await form.getByLabel('会话名称', { exact: true }).inputValue(), 'UnsavedHost');
  await form.getByLabel('会话名称', { exact: true }).fill('RenamedHost');
  await form.getByRole('button', { name: '保存会话', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  await waitUntil(async () => (await tabs().filter({ hasText: 'RenamedHost' }).count()) === 1, 'renaming in properties updates live tab title');

  // Duplicate Session on an SSH tab with unsaved password prompts CredentialsDialog (fresh connection).
  await tabs().filter({ hasText: 'RenamedHost' }).first().click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '复制会话', exact: true }).click();
  const credDialog = page.getByRole('dialog', { name: '连接认证', exact: true });
  await credDialog.waitFor();
  await credDialog.locator('input[type="password"]').fill(server.password);
  await credDialog.getByRole('button', { name: '连接服务器', exact: true }).click();
  await waitUntil(async () => (await tabs().filter({ hasText: 'RenamedHost' }).count()) === 2, 'duplicate session opens a new independent tab');
  assert.equal(authCount, authBeforeDupChannel + 1, 'Duplicate Session performs a fresh SSH authentication');

  // 3. SSH tab with SAVED password: Duplicate Session connects directly without prompting!
  await page.evaluate(async fixture => {
    const session = await window.winshaw.saveSession({
      id: crypto.randomUUID(), name: 'SavedHost', group: '右键测试', host: fixture.host, port: fixture.port,
      username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: []
    }, { password: fixture.password, remember: true });
    await window.winshaw.connect(session.id);
  }, { host: server.host, port: server.port, username: server.username, password: server.password });
  await waitUntil(async () => (await tabs().filter({ hasText: 'SavedHost' }).count()) === 1, 'saved-password tab opened');
  await tabs().filter({ hasText: 'SavedHost' }).first().click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '复制会话', exact: true }).click();
  await waitUntil(async () => (await tabs().filter({ hasText: 'SavedHost' }).count()) === 2, 'duplicate saved-password session opens immediately');
  await waitUntil(async () => (await tabs().filter({ hasText: 'SavedHost' }).nth(1).locator('.status-dot.ready').count()) === 1, 'duplicated saved-password session ready');

  // 4. Close tabs to the right & Close other tabs + Escape keyboard dismiss.
  const firstRenamed = tabs().filter({ hasText: 'RenamedHost' }).first();
  await firstRenamed.locator('.tab-select').focus();
  await page.keyboard.press('Shift+F10');
  await tabMenu().waitFor();
  await page.keyboard.press('Escape');
  await tabMenu().waitFor({ state: 'hidden' });

  await firstRenamed.click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '关闭右侧标签', exact: true }).click();
  await waitUntil(async () => (await tabs().filter({ hasText: 'SavedHost' }).count()) === 0 && (await tabs().filter({ hasText: 'RenamedHost' }).count()) === 1, 'close tabs to the right');

  await firstRenamed.click({ button: 'right' });
  await tabMenu().getByRole('menuitem', { name: '关闭其他标签', exact: true }).click();
  await waitUntil(async () => (await tabs().count()) === 1 && (await tabs().first().textContent())?.includes('RenamedHost'), 'close other tabs leaves only clicked tab');

  // Ensure the unsavedId variable was valid (sanity check against deleting session -> disabled properties).
  await page.evaluate(id => window.winshaw.deleteSession(id), unsavedId);
  await tabs().first().click({ button: 'right' });
  assert.equal(await tabMenu().getByRole('menuitem', { name: '属性', exact: true }).isDisabled(), true, 'properties disabled after session deletion');
  assert.equal(await tabMenu().getByRole('menuitem', { name: '复制会话', exact: true }).isDisabled(), true, 'duplicate session disabled after session deletion');
  await page.keyboard.press('Escape');

  assert.deepEqual(errors, []);
  console.log('PASS: terminal tab right-click menu supports duplicate session, duplicate SSH channel without re-auth, properties, reconnect/disconnect and bulk close');
} finally {
  if (app) {
    const child = app.process();
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); });
      await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      await exited; clearTimeout(timer);
    }
  }
  await server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
