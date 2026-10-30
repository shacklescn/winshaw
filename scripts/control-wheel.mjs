import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';
const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-control-wheel-'));
const fixture = await startTestServer(); let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' } });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow(); await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  await page.evaluate(async fixture => {
    const session = await window.winshaw.saveSession({ id: crypto.randomUUID(), name: '滚轮字号', group: '', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
    await window.winshaw.connect(session.id, { password: fixture.password });
  }, { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password });
  const font = () => page.evaluate(async () => (await window.winshaw.bootstrap()).state.settings.fontSize);
  const wheel = async delta => { await page.keyboard.down('Control'); try { await page.mouse.wheel(0, delta); } finally { await page.keyboard.up('Control'); } };
  const screen = page.locator('.xterm-screen').first(); await screen.click(); await screen.hover();
  const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const initial = await font();
  await wheel(-100); await waitUntil(async () => await font() === initial + 1, 'Control + wheel up enlarges the terminal font', 2000);
  await wheel(100); await waitUntil(async () => await font() === initial, 'Control + wheel down reduces the terminal font');
  await page.mouse.wheel(0, -100); await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(await font(), initial, 'plain wheel scrolls without changing the font');
  const prevented = await screen.evaluate(node => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -1, deltaMode: 1 }); node.dispatchEvent(event); return event.defaultPrevented;
  });
  assert.equal(prevented, true); await waitUntil(async () => await font() === initial + 1, 'line-mode wheel');
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  await page.getByRole('dialog').getByLabel('会话名称', { exact: true }).evaluate(node => node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 })));
  assert.equal(await font(), initial + 1, 'dialog inputs cannot change the terminal font'); await page.keyboard.press('Escape');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()), zoom, 'Control wheel does not zoom the application page');
  console.log('PASS: real Control+wheel changes terminal font only, ordinary scrolling preserved, line-mode supported, dialog excluded, page zoom unchanged');
} finally {
  if (app) { const child = app.process(); if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await exited; clearTimeout(timer); } }
  await fixture.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
