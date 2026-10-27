import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const fixture = await startTestServer();
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-font-shortcuts-'));
const logPath = path.join(profile, 'terminal.log');
await mkdir(path.resolve('artifacts'), { recursive: true });
let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, logPath);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const connection = await page.evaluate(async fixture => {
    const session = { id: crypto.randomUUID(), name: '字号快捷键验收', host: fixture.host, port: fixture.port, username: fixture.username,
      auth: 'password', group: '', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] };
    await window.winshaw.saveSession(session);
    return window.winshaw.connect(session.id, { password: fixture.password });
  }, { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password });
  const font = page.getByLabel('终端字号', { exact: true });
  const expectFont = size => waitUntil(async () => {
    const saved = (await page.evaluate(() => window.winshaw.bootstrap())).state.settings.fontSize;
    const rendered = await page.locator('.terminal-pane:visible .xterm-rows').evaluate(node => getComputedStyle(node).fontSize);
    return saved === size && await font.inputValue() === String(size) && rendered === `${size}px`;
  }, `font size ${size} saved, selected and rendered`, 5000);
  await expectFont(13);
  await page.locator('.terminal-pane:visible .xterm-screen').click();
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('xterm-helper-textarea')), true);
  await page.keyboard.press('Meta+Equal');
  await expectFont(14); // Old code skips xterm's textarea and must fail here.
  await page.keyboard.press('Meta+Shift+Equal');
  await expectFont(15);
  await page.keyboard.press('Meta+Minus');
  await expectFont(14);

  // Hold Command and send a burst to catch dropped increments between IPC saves/renders.
  await page.keyboard.down('Meta');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Equal');
  await page.keyboard.up('Meta');
  await expectFont(19);
  await page.keyboard.down('Meta');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Minus');
  await page.keyboard.up('Meta');
  await expectFont(15);
  assert.deepEqual(await font.locator('option').evaluateAll(options => options.map(option => Number(option.value))), Array.from({ length: 19 }, (_, i) => i + 10));
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), 1, 'font shortcuts must not zoom the whole application');

  // Ordinary text input remains an editing context, not a terminal font target.
  const address = page.getByLabel('连接地址', { exact: true });
  await address.fill('user@example.com');
  await address.press('Meta+Equal');
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).state.settings.fontSize, 15);
  assert.equal(await address.inputValue(), 'user@example.com');
  await page.locator('.terminal-pane:visible .xterm-screen').click();
  for (const [boundary, key] of [[28, 'Meta+Equal'], [10, 'Meta+Minus']]) {
    await page.evaluate(fontSize => window.winshaw.saveSettings({ fontSize }), boundary);
    await expectFont(boundary);
    await page.keyboard.press(key);
    await page.keyboard.press(key);
    await expectFont(boundary);
  }
  await page.keyboard.press('Meta+Equal');
  await expectFont(11);
  await page.keyboard.type('echo font-shortcut-sentinel');
  await page.keyboard.press('Enter');
  await waitUntil(async () => {
    await page.evaluate(id => window.winshaw.exportLog(id), connection.id);
    return (await readFile(logPath, 'utf8')).includes('font-shortcut-sentinel');
  }, 'terminal input still reaches SSH after resize');
  const log = await readFile(logPath, 'utf8');
  assert.equal(log.includes('\x1b='), false, 'font shortcuts must not send Meta+= to shell');
  assert.equal(log.includes('\x1b-'), false, 'font shortcuts must not send Meta+- to shell');
  const persisted = JSON.parse(await readFile(path.join(profile, 'state.json'), 'utf8'));
  assert.equal(persisted.settings.fontSize, 11);
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).connections.find(c => c.id === connection.id).status, 'ready');
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.resolve('artifacts/winshaw-font-shortcuts.png') });
  console.log('PASS: focused xterm Cmd+= / Cmd+Shift+= / Cmd+-, burst increments, all sizes10–28, normal input exclusion, page zoom unchanged, saved settings and SSH input');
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
  await fixture.close();
  await rm(profile, { recursive: true, force: true });
}
