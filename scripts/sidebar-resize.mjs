import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-sidebar-width-'));
const sizes = [];
const fixture = await startTestServer({ onPty: size => sizes.push(size), onWindowChange: size => sizes.push(size) });
const errors = [];
let app;
const start = async () => {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || createRequire(import.meta.url)('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DEV: '0', WINSHAW_DATA_DIR: profile }
  });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.session-manager-heading').waitFor();
  return page;
};
const stop = async () => {
  if (app) { await app.close(); app = undefined; }
};
try {
  let page = await start();
  const sidebarWidth = () => page.locator('.sidebar').evaluate(node => node.getBoundingClientRect().width);
  const splitter = () => page.getByRole('separator', { name: '调整会话管理器宽度' });
  const drag = async delta => {
    const box = await splitter().boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try { await page.mouse.move(x + delta, y, { steps: 6 }); } finally { await page.mouse.up(); }
  };
  const widthIs = target => waitUntil(async () => await sidebarWidth() === target, `sidebar width ${target}`, 2500);
  const setWindow = width => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 750), width);

  assert.equal(await splitter().count(), 1, 'session manager and terminal have a draggable separator');
  await setWindow(1440);
  await widthIs(240);
  const rect = await splitter().boundingBox();
  assert.ok(rect.width >= 7 && rect.height > 400, 'the full-height divider is easy to grab');
  assert.equal(await splitter().evaluate(el => getComputedStyle(el).cursor), 'col-resize');
  await page.evaluate(async endpoint => {
    const session = await window.winshaw.saveSession({
      id: crypto.randomUUID(), name: '分隔线验收', host: endpoint.host, port: endpoint.port, username: endpoint.username,
      auth: 'password', group: '', color: '#6699ff', keepalive: 30, favorite: false, tags: [], tunnels: [], remotePath: '/'
    });
    await window.winshaw.connect(session.id, { password: endpoint.password });
  }, { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password });
  await waitUntil(() => sizes.at(-1)?.cols > 0, 'SSH PTY is ready');
  const originalCols = sizes.at(-1).cols;
  const terminal = page.locator('.terminal-pane:visible .xterm-helper-textarea');
  await terminal.focus();
  await page.keyboard.type('echo winshaw-drag-');
  await drag(96); await widthIs(336);
  assert.ok(await terminal.evaluate(el => el === document.activeElement), 'pointer resizing keeps terminal input focused');
  await page.keyboard.type('typing');
  await page.keyboard.press('Enter');
  await page.locator('.terminal-pane:visible .xterm-rows').getByText('winshaw-drag-typing', { exact: false }).first().waitFor();
  await waitUntil(() => sizes.at(-1).cols < originalCols, 'wider sidebar shrinks the remote PTY');
  await drag(-96); await widthIs(240);
  await waitUntil(() => sizes.at(-1).cols === originalCols, 'dragging left restores the remote PTY columns');

  await splitter().press('Home'); await widthIs(208);
  await drag(-95); await widthIs(208);
  await splitter().press('ArrowRight'); await widthIs(224);
  await splitter().press('ArrowLeft'); await widthIs(208);
  await splitter().press('End'); await widthIs(480);
  await drag(120); await widthIs(480);
  assert.equal(await splitter().getAttribute('aria-valuenow'), '480');
  await setWindow(1060); await widthIs(460);
  assert.ok((await page.locator('.main-workspace').boundingBox()).width >= 600);
  await setWindow(1440); await widthIs(480);

  await drag(-128); await widthIs(352);
  const toggleSidebar = page.getByRole('button', {name:'切换会话管理器',exact:true});
  await toggleSidebar.click(); assert.equal(await splitter().count(), 0);
  await toggleSidebar.click(); await widthIs(352);
  await page.getByRole('button', {name:'最大化终端',exact:true}).click();
  assert.equal(await splitter().count(), 0);
  await page.getByRole('button', {name:'还原终端',exact:true}).click(); await widthIs(352);
  await page.locator('.workspace-switch').getByRole('button', {name:/文件/}).click();
  await drag(-40); await widthIs(312);
  await page.locator('.workspace-switch').getByRole('button', {name:/终端/}).click(); await widthIs(312);
  await stop();
  page = await start(); await widthIs(312);
  assert.deepEqual(errors, []);
  console.log('PASS: full-height pointer drag in both directions, live SSH PTY dimensions, keyboard, bounds, window resize, hide/maximize, SFTP switch and restart');
} finally {
  await stop(); await fixture.close(); await rm(profile, {recursive:true,force:true,maxRetries:3,retryDelay:100});
}
