import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';
const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-tab-order-'));
const server = await startTestServer(); let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' } });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow(); await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  for (const name of ['A', 'B', 'C']) await page.evaluate(async ({ name, fixture }) => {
    const session = await window.winshaw.saveSession({ id: crypto.randomUUID(), name, group: '标签排序', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
    await window.winshaw.connect(session.id, { password: fixture.password });
  }, { name, fixture: { host: server.host, port: server.port, username: server.username, password: server.password } });
  const tab = name => page.locator('.connection-tab').filter({ has: page.locator('.tab-select', { hasText: new RegExp(`^${name}$`) }) });
  const order = () => page.locator('.connection-tab .tab-select').allTextContents();
  assert.equal(await tab('C').evaluate(node => node.draggable), true, 'terminal tabs must be draggable');
  await tab('C').dragTo(tab('A'));
  await waitUntil(async () => (await order()).join(',') === 'C,A,B', 'pointer drag reorders the terminal tabs');
  assert.equal(await page.locator('.connection-tab.active .tab-select').innerText(), 'C', 'dragging preserves active terminal');
  await tab('C').dragTo(tab('B'));
  await waitUntil(async () => (await order()).join(',') === 'A,B,C', 'dragging right reaches the final position', 2500);
  await tab('A').dragTo(tab('C'));
  await waitUntil(async () => (await order()).join(',') === 'B,C,A', 'first tab can move to the end', 2500);
  await tab('A').dragTo(tab('B')); await tab('C').dragTo(tab('A'));
  await waitUntil(async () => (await order()).join(',') === 'C,A,B', 'restore order for split test');
  await page.getByRole('button', { name: '双终端分屏', exact: true }).click();
  await page.getByRole('dialog').getByRole('button').filter({ has: page.locator('strong', { hasText: /^A$/ }) }).click();
  await tab('A').dragTo(tab('C'));
  await waitUntil(async () => (await order()).join(',') === 'A,C,B', 'ordering while split');
  assert.equal(await page.locator('.terminal-pane:visible').count(), 2);
  assert.equal(await page.locator('.connection-tab.active .tab-select').innerText(), 'C');
  assert.equal((await page.evaluate(() => window.winshaw.bootstrap())).connections.filter(item => item.status === 'ready').length, 3);
  await page.locator('.terminal-pane:visible').first().locator('.xterm-screen').click();
  await page.keyboard.type('echo order-preserves-shell'); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '结束分屏', exact: true }).click();
  const beforeForgery = await order();
  const forged = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData('application/x-winshaw-terminal-tab', crypto.randomUUID()); return data; });
  await tab('A').dispatchEvent('drop', { dataTransfer: forged }); assert.deepEqual(await order(), beforeForgery);
  const stale = await page.evaluateHandle(() => new DataTransfer()); await tab('B').dispatchEvent('dragstart', { dataTransfer: stale });
  await tab('B').locator('.tab-close').click(); await waitUntil(async () => (await order()).length === 2, 'close after reordering');
  await tab('A').dispatchEvent('drop', { dataTransfer: stale });
  assert.deepEqual(await order(), ['A', 'C'], 'closed source cannot be reinserted by an old drag token');
  await tab('A').dragTo(tab('C')); await waitUntil(async () => (await order()).join(',') === 'C,A', 'two tabs can move right', 2500);
  await tab('C').dragTo(tab('A')); await waitUntil(async () => (await order()).join(',') === 'A,C', 'two tabs can swap back', 2500);
  assert.deepEqual(errors, []);
  console.log('PASS: pointer dragging reorders tabs while preserving active SSH terminal and split connections, terminal input and close still work');
} finally {
  if (app) { const child = app.process(); if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await exited; clearTimeout(timer); } }
  await server.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
