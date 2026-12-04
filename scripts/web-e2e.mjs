import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createWebServer } from '../src/server/app.ts';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

function findBrowserExecutable() {
  for (const candidate of [
    process.env.WINSHAW_BROWSER,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return undefined;
}

const root = await mkdtemp(path.join(tmpdir(), 'winshaw-web-e2e-'));
const dataDir = path.join(root, 'data');
const localDir = path.join(root, 'workspace');
let authCount = 0;
const sshServer = await startTestServer({ onAuth: () => authCount++ });
const serverOptions = {
  host: '127.0.0.1',
  port: 0,
  dataDir,
  localDir,
  staticDir: path.resolve('dist/renderer'),
  password: 'web-e2e-password',
};
let web = await createWebServer(serverOptions);

let browser;
try {
  await writeFile(path.join(sshServer.root, 'remote.txt'), 'initial remote line\n');
  const executablePath = findBrowserExecutable();
  // Unlike localhost, a regular HTTP hostname exposes the same browser APIs as a remote IP.
  // Resolve only in this test browser and keep the server bound to the loopback interface.
  browser = await chromium.launch({
    headless: true,
    args: ['--host-resolver-rules=MAP winshaw.test 127.0.0.1', '--no-proxy-server'],
    ...(executablePath ? { executablePath } : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  // 1. Open browser -> Login Gate -> authenticate with WINSHAW_PASSWORD.
  await page.goto(`http://winshaw.test:${web.port}`);
  assert.deepEqual(await page.evaluate(() => [window.isSecureContext, typeof crypto.randomUUID]), [false, 'undefined']);
  await page.getByLabel('访问密码', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: '进入工作区', exact: true }).click();
  await page.getByText('访问密码错误').waitFor();
  await page.getByLabel('访问密码', { exact: true }).fill('web-e2e-password');
  await page.getByRole('button', { name: '进入工作区', exact: true }).click();
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();

  // Save without connecting, just as a user configuring a host from an ordinary HTTP origin would.
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  const savedName = 'HTTP saved session';
  const createDialog = page.getByRole('dialog', { name: '新建 SSH 会话', exact: true });
  await waitUntil(async () => {
    assert.deepEqual(errors, [], 'opening the form must not crash the renderer');
    return createDialog.isVisible();
  }, 'new SSH session dialog over HTTP');
  await createDialog.getByLabel('会话名称', { exact: true }).fill(savedName);
  await createDialog.getByLabel('主机地址', { exact: true }).fill('example.invalid');
  await createDialog.getByLabel('用户名', { exact: true }).fill('test');
  await createDialog.getByRole('button', { name: '保存会话', exact: true }).click();
  const savedSession = page.locator('.session-item').filter({ hasText: savedName });
  await savedSession.waitFor();
  await page.reload();
  await savedSession.waitFor();

  // 2. Local bash shell via '+' button works over WebSocket.
  await page.getByLabel('新建本地终端 ⌘T').click();
  await page.locator('.connection-tab', { hasText: '本地Shell' }).first().waitFor();
  await page.waitForTimeout(800);
  await page.locator('.terminal-pane:visible .xterm-screen').first().click();
  await page.keyboard.type('echo web-bash-ok\n');
  await waitUntil(async () => ((await page.locator('.terminal-pane:visible .xterm-rows').first().textContent()) || '').includes('web-bash-ok'), 'local bash terminal output in browser');

  // 3. Create SSH session in UI and connect -> browser Host Key modal -> SSH ready!
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  const form = page.getByRole('dialog', { name: '新建 SSH 会话', exact: true });
  await form.waitFor();
  await form.getByLabel('会话名称', { exact: true }).fill('ContainerSSH');
  await form.getByLabel('主机地址', { exact: true }).fill(sshServer.host);
  await form.getByLabel('端口', { exact: true }).fill(String(sshServer.port));
  await form.getByLabel('用户名', { exact: true }).fill(sshServer.username);
  await form.getByLabel(/密码（可选）/).fill(sshServer.password);
  await form.getByLabel('安全保存此凭据', { exact: true }).check();
  await form.getByRole('button', { name: '保存并连接', exact: true }).click();

  // Browser renders host key trust modal instead of native Electron dialog!
  const hostDialog = page.getByRole('dialog', { name: '确认服务器身份', exact: true });
  await hostDialog.waitFor();
  assert.match(await hostDialog.textContent() || '', /SHA256:/);
  await hostDialog.getByRole('button', { name: '信任并连接', exact: true }).click();
  await hostDialog.waitFor({ state: 'hidden' });

  await waitUntil(async () => (await page.locator('.connection-tab', { hasText: 'ContainerSSH' }).locator('.status-dot.ready').count()) === 1, 'SSH connected in browser');
  await page.locator('.terminal-pane:visible .xterm-screen').first().click();
  await page.keyboard.type('echo web-ssh-ready\n');
  await waitUntil(async () => ((await page.locator('.terminal-pane:visible .xterm-rows').first().textContent()) || '').includes('web-ssh-ready'), 'SSH shell output in browser');

  // 4. Right-click terminal tab -> Duplicate SSH Channel without re-authenticating & Properties!
  const authBeforeDup = authCount;
  await page.locator('.connection-tab', { hasText: 'ContainerSSH' }).first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '标签操作', exact: true });
  await menu.waitFor();
  await menu.getByRole('menuitem', { name: '复制 SSH 渠道', exact: true }).click();
  await waitUntil(async () => (await page.locator('.connection-tab', { hasText: 'ContainerSSH' }).count()) === 2, 'duplicated SSH channel in browser');
  assert.equal(authCount, authBeforeDup, 'browser Duplicate SSH Channel must reuse live SSH transport');
  if (process.env.WINSHAW_WEB_SHOT) await page.screenshot({ path: process.env.WINSHAW_WEB_SHOT });

  // 5. Refresh browser page -> active tabs and replayed terminal output survive reload!
  await page.reload();
  await waitUntil(async () => (await page.locator('.connection-tab', { hasText: 'ContainerSSH' }).count()) === 2, 'SSH tabs preserved after browser refresh');
  await page.locator('.connection-tab', { hasText: 'ContainerSSH' }).first().locator('.tab-select').click();
  await waitUntil(async () => ((await page.locator('.terminal-pane:visible .xterm-rows').first().textContent()) || '').includes('web-ssh-ready'), 'terminal log replayed after browser refresh');

  // 6. SFTP Files workspace -> edit remote file & download local file in browser!
  await page.getByRole('button', { name: /文件/ }).first().click();
  await page.getByRole('row', { name: /remote\.txt/ }).waitFor();
  await page.getByRole('row', { name: /remote\.txt/ }).dblclick();
  const editor = page.getByRole('dialog', { name: /remote\.txt/ });
  await editor.waitFor();
  await editor.locator('textarea').fill('edited from browser\n');
  await editor.getByRole('button', { name: '保存到服务器', exact: true }).click();
  await waitUntil(async () => (await readFile(path.join(sshServer.root, 'remote.txt'), 'utf8')) === 'edited from browser\n', 'remote SFTP edit saved from browser');
  await editor.getByRole('button', { name: '关闭', exact: true }).click();

  // 7. Browser export triggers a real download.
  await page.getByRole('button', { name: '导出', exact: true }).click();
  const exportDialog = page.getByRole('dialog', { name: '导出会话', exact: true });
  await exportDialog.waitFor();
  await exportDialog.getByRole('button', { name: '全选', exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportDialog.getByRole('button', { name: '导出…', exact: true }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'winshaw-sessions.json');
  const dlPath = await download.path();
  assert.ok(dlPath && (await readFile(dlPath, 'utf8')).includes('ContainerSSH'));

  // 8. Logout returns to login screen.
  await page.getByLabel('退出登录', { exact: true }).click();
  await page.getByLabel('访问密码', { exact: true }).waitFor();

  await web.close();
  web = await createWebServer(serverOptions);
  // Also check the persisted session on the secure-context localhost path after a fresh server boot.
  await page.goto(web.url);
  assert.deepEqual(await page.evaluate(() => [window.isSecureContext, typeof crypto.randomUUID]), [true, 'function']);
  await page.getByLabel('访问密码', { exact: true }).fill('web-e2e-password');
  await page.getByRole('button', { name: '进入工作区', exact: true }).click();
  await savedSession.waitFor();
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  await createDialog.waitFor();
  await createDialog.getByRole('button', { name: '取消', exact: true }).click();

  assert.deepEqual(errors, []);
  console.log('PASS: ordinary HTTP session creation, save, refresh and server restart; browser login, local shell, SSH and host trust, channel duplication, SFTP edit, export and logout');
} finally {
  if (browser) await browser.close();
  await web.close();
  await sshServer.close();
  await rm(root, { recursive: true, force: true });
}
