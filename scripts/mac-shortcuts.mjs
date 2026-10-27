import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const server = await startTestServer();
const interactive = await startTestServer({ keyboardInteractive: true });
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-mac-shortcuts-'));
const logPath = path.join(profile, 'terminal.log');
await writeFile(path.join(server.root, 'edit.txt'), 'original content\n');
await mkdir(path.resolve('artifacts'), { recursive: true });
let app;
try {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || require('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000,
  });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showMessageBox = async (...args) => ({ response: (args.at(-1).title === '确认服务器身份') ? 1 : 0, checkboxChecked: false });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, logPath);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const createSession = async (name, fixture = server) => page.evaluate(async ({ name, fixture }) => {
    const session = { id: crypto.randomUUID(), name, host: fixture.host, port: fixture.port, username: fixture.username,
      auth: 'password', group: '', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] };
    await window.winshaw.saveSession(session);
    return session;
  }, { name, fixture: { host: fixture.host, port: fixture.port, username: fixture.username } });
  const connect = async name => {
    const session = await createSession(name);
    return page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: server.password });
  };
  const status = id => page.evaluate(async id => (await window.winshaw.bootstrap()).connections.find(c => c.id === id)?.status, id);
  const expectTabs = count => waitUntil(async () => {
    assert.equal(page.isClosed(), false, 'Closing a tab must keep the main window open');
    return await page.locator('.connection-tab').count() === count;
  }, `${count} remaining tabs`, 10000);
  // Synthetic Chromium key events bypass Cocoa menu accelerators on macOS.
  // Exercise the real registered native command, resolving its accelerator first.
  const nativeCommand = chord => app.evaluate(({ app, BrowserWindow, Menu }, chord) => {
    const items = Menu.getApplicationMenu().items.flatMap(item => item.submenu?.items ?? []);
    const normalize = value => value.toLowerCase().replace(/cmdorctrl|commandorcontrol|command|cmd/g, 'meta');
    const item = items.find(item => normalize(item.accelerator || (item.role === 'close' ? 'Meta+W' : item.role === 'quit' ? 'Meta+Q' : '')) === normalize(chord));
    if (!item) throw new Error(`No native menu command for ${chord}`);
    if (normalize(chord) === 'meta+w' && item.role === 'close') throw new Error('Cmd+W is bound to whole-window close instead of the current tab');
    const windows = BrowserWindow.getAllWindows();
    const win = windows.find(win => !!win.getParentWindow()) || windows.find(win => !win.getParentWindow());
    win?.focus();
    // Cocoa handles built-in roles outside MenuItem.click; use their platform action here.
    if (item.role === 'close') win?.close();
    else if (item.role === 'quit') app.quit();
    else item.click(item, win, {});
  }, chord);
  const press = chord => chord.startsWith('Meta+') ? nativeCommand(chord) : page.keyboard.press(chord);
  const first = await connect('Mac tab one');
  const second = await connect('Mac tab two');
  await expectTabs(2);
  await page.locator('.terminal-pane:visible .xterm-screen').click();
  await press('Meta+w');
  await expectTabs(1);
  assert.equal(await status(second.id), 'disconnected');
  assert.equal(await status(first.id), 'ready', 'Cmd+W must not disconnect the other tab');
  console.log('shortcuts: native Cmd+W command closes only the current tab');

  // Ctrl remains shell input on macOS; it must not trigger application commands.
  await page.locator('.terminal-pane:visible .xterm-screen').click();
  for (const key of ['f', 'n', 'k']) await press(`Control+${key}`);
  await press('Enter');
  await waitUntil(async () => {
    await page.evaluate(id => window.winshaw.exportLog(id), first.id);
    return (await readFile(logPath, 'utf8')).includes('\x06\x0e\x0b');
  }, 'Ctrl+F/N/K reach the SSH shell');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.getByPlaceholder('查找终端内容').count(), 0);

  const split = await connect('Mac split right');
  await page.locator('.tab-select').filter({ hasText: 'Mac tab one' }).click();
  await page.getByRole('button', { name: '双终端分屏', exact: true }).click();
  await page.getByRole('dialog').locator('.split-option').filter({ hasText: 'Mac split right' }).click();
  await page.locator('.terminal-pane:visible').nth(1).locator('.xterm-screen').click();
  await press('Meta+w');
  await expectTabs(1);
  assert.equal(await status(split.id), 'disconnected', 'Cmd+W closes the focused split pane');
  assert.equal(await status(first.id), 'ready');
  await page.getByRole('button', { name: '导出当前终端日志', exact: true }).click();
  assert.ok((await readFile(logPath, 'utf8')).includes('\x06\x0e\x0b'), 'focus moves back to surviving terminal');

  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  await page.getByRole('dialog').getByLabel('会话名称', { exact: true }).fill('unfinished form');
  await press('Meta+w');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await expectTabs(1);
  assert.equal(await status(first.id), 'ready', 'closing a dialog preserves its underlying tab');

  await page.locator('.workspace-switch button').nth(1).click();
  const remote = page.locator('.file-pane').nth(1);
  await remote.getByRole('row').filter({ hasText: 'edit.txt' }).dblclick();
  await page.locator('.text-editor').fill('unsaved content');
  await press('Meta+w');
  await page.getByText('尚有未保存的修改。', { exact: true }).waitFor();
  assert.equal(await page.locator('.text-editor').inputValue(), 'unsaved content');
  assert.equal(await status(first.id), 'ready');
  await page.getByRole('button', { name: '放弃修改并关闭', exact: true }).click();
  assert.equal(await readFile(path.join(server.root, 'edit.txt'), 'utf8'), 'original content\n');

  // A paused real SFTP job holds no active IO and deterministically exercises tab close protection.
  const source = path.join(profile, 'pause-source.bin');
  await writeFile(source, Buffer.alloc(4 * 1024 * 1024, 42));
  const task = await page.evaluate(async ({ source, id }) => {
    const [task] = await window.winshaw.enqueueTransfer({ source: { side: 'local', path: source },
      destination: { side: 'remote', connectionId: id, path: '/pause-target.bin' }, conflict: 'skip' });
    await window.winshaw.controlTransfer(task.id, 'pause');
    return task;
  }, { source, id: first.id });
  await waitUntil(() => page.evaluate(async id => (await window.winshaw.bootstrap()).transfers.find(t => t.id === id)?.status === 'paused', task.id), 'paused SFTP task');
  await press('Meta+w');
  await page.getByRole('dialog', { name: '断开连接并关闭标签？', exact: true }).waitFor();
  await page.getByRole('button', { name: '保留连接', exact: true }).click();
  assert.equal(await status(first.id), 'ready');
  await press('Meta+w');
  await page.getByRole('dialog', { name: '断开连接并关闭标签？', exact: true }).waitFor();
  await press('Meta+w');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await status(first.id), 'ready', 'repeated Cmd+W dismisses, never approves, transfer confirmation');
  await page.evaluate(id => window.winshaw.controlTransfer(id, 'cancel'), task.id);

  // Native authentication is its own modal BrowserWindow and must never close the parent tab.
  const authSession = await createSession('native auth modal', interactive);
  const pending = page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }).then(() => 'unexpected success', () => 'cancelled'),
    { id: authSession.id, password: interactive.password });
  await waitUntil(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => !!w.getParentWindow())), 'native authentication child');
  const authPage = await app.waitForEvent('window', { predicate: candidate => candidate !== page, timeout: 1000 }).catch(() => app.windows().find(candidate => candidate !== page));
  assert.ok(authPage);
  await authPage.locator('input').first().waitFor();
  await nativeCommand('Meta+w');
  assert.equal(await pending, 'cancelled');
  assert.equal(await status(first.id), 'ready', 'native auth cancel leaves the established connection open');
  // The failed attempt remains a tab; close it before testing the last established tab.
  await expectTabs(2);
  await press('Meta+w');
  await expectTabs(1);
  assert.equal(await status(first.id), 'ready');
  await press('Meta+w');
  await expectTabs(0);
  await page.locator('.welcome-tab').waitFor();
  await page.locator('.quick-start').waitFor();
  await press('Meta+w');
  await expectTabs(0);
  console.log('shortcuts: split focus, dialogs, unsaved edit, transfer cancel, native auth and empty home');

  const nativeMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap(item => item.submenu?.items ?? [])
    .map(item => ({ label: item.label, role: item.role, accelerator: item.accelerator })));
  assert.ok(nativeMenu.some(item => item.label === '关闭当前标签' && item.accelerator === 'CmdOrCtrl+W'));
  assert.ok(nativeMenu.some(item => item.role === 'close' && item.accelerator === 'CmdOrCtrl+Shift+W'));
  await page.screenshot({ path: path.resolve('artifacts/winshaw-mac-shortcuts.png') });
  // Explicit close-window leaves the macOS process running; Dock activate opens a fresh window.
  await press('Meta+Shift+w');
  await waitUntil(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 0), 'explicit window close');
  assert.equal(app.process().exitCode, null);
  assert.equal(app.process().signalCode, null);
  const newWindow = app.waitForEvent('window');
  await app.evaluate(({ app }) => app.emit('activate'));
  await waitUntil(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 1), 'Dock activate reopens window');
  const reopened = await newWindow;
  await reopened.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  assert.equal((await reopened.evaluate(() => window.winshaw.bootstrap())).connections.length, 0);
  assert.deepEqual(errors, []);
  const child = app.process();
  const exited = new Promise(resolve => child.once('exit', resolve));
  await nativeCommand('Meta+q').catch(error => { if (!/closed|Target/.test(error.message)) throw error; });
  await Promise.race([exited, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('Cmd+Q must quit the application')), 10000); timeout.unref();
  })]);
  assert.equal(child.exitCode, 0);
  console.log('PASS: native macOS Cmd+W tab/dialog close, real Ctrl shell input, safeguards, Cmd+Shift+W window close, Dock reopen and Cmd+Q quit');
} catch (error) {
  if (app) {
    const page = app.windows().find(candidate => !candidate.isClosed());
    if (page) {
      await page.screenshot({ path: path.resolve('artifacts/winshaw-mac-shortcuts-failure.png') }).catch(() => {});
      console.error(await page.locator('body').innerText().catch(() => 'Window unavailable'));
      console.error(await page.evaluate(() => window.winshaw?.bootstrap()).catch(() => 'Bootstrap unavailable'));
    }
  }
  throw error;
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
  await server.close(); await interactive.close();
  await rm(profile, { recursive: true, force: true });
}
