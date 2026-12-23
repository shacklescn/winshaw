import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createWebServer } from '../src/server/app.ts';
import { startReadlineServer } from '../tests/helpers/readline-server.ts';
import { waitUntil } from './test-utils.ts';

// With a disposable Docker instance bound to loopback, exercise its Linux PTY instead of loopback SSH.
const dockerPort = Number(process.env.WINSHAW_TEST_CONTAINER_PORT);
const password = process.env.WINSHAW_TEST_PASSWORD || 'web-test-lrzsz';
const root = await mkdtemp(path.join(tmpdir(), 'winshaw-web-zmodem-'));
const file = randomBytes(1024 * 1024 + 29);
const name = 'spark-examples_2.11-2.2.1.jar';
const sz = dockerPort ? 'sz' : process.env.WINSHAW_SZ || 'sz';
const rz = dockerPort ? 'rz' : process.env.WINSHAW_RZ || 'rz';
let remote, web, browser, page;
try {
  if (!dockerPort) {
    remote = await startReadlineServer({ prompt: 'remote$ ' });
    web = await createWebServer({ host: '127.0.0.1', port: 0, dataDir: root, staticDir: path.resolve('dist/renderer'), password });
  }
  const executablePath = [process.env.WINSHAW_BROWSER, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && existsSync(p));
  browser = await chromium.launch({ executablePath, args: ['--host-resolver-rules=MAP winshaw.test 127.0.0.1', '--no-proxy-server'] });
  page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://winshaw.test:' + (dockerPort || web.port));
  await page.getByLabel('访问密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '进入工作区', exact: true }).click();
  await page.locator('.session-manager-heading').waitFor();
  const connection = page.evaluate(async config => {
    window.fixtureLog = '';
    window.winshaw.onEvent(event => {
      if (event.type === 'terminal') window.fixtureLog += event.data;
    });
    if (!config) return window.winshaw.openLocalShell();
    const { password, ...endpoint } = config;
    const session = await window.winshaw.saveSession({ ...endpoint, name: 'web-lrzsz', auth: 'password',
      group: '', color: '#6699ff', keepalive: 30, favorite: false, tags: [], tunnels: [], remotePath: '/' });
    return window.winshaw.connect(session.id, { password });
  }, remote && { id: randomUUID(), host: remote.host, port: remote.port, username: remote.username, password: remote.password });
  if (remote) await page.getByRole('button', { name: '信任并连接' }).click();
  const { id } = await connection;
  const log = () => page.evaluate(() => window.fixtureLog);
  const send = command => page.evaluate(({ id, command }) => window.winshaw.terminalWrite(id, command + '\r'), { id, command });
  const output = text => waitUntil(async () => (await log()).includes(text), text, 20000);
  const ready = async (after = '') => waitUntil(async () => {
    const text = await log();
    return text.includes(after) && text.slice(after ? text.lastIndexOf(after) : 0).includes('$ ');
  }, 'shell ready ' + after);
  await ready();
  await send('"' + rz + '" -y');
  const upload = page.getByRole('dialog', { name: 'rz · 上传文件' });
  await waitUntil(async () => {
    assert.doesNotMatch(await log(), /\x18B01[0-9a-f]{12}/i, 'ZRINIT leaked to the terminal');
    return upload.isVisible();
  }, 'rz upload prompt');
  const chooser = page.waitForEvent('filechooser');
  await upload.getByRole('button', { name: '选择文件' }).click();
  await (await chooser).setFiles([{ name, mimeType: 'application/octet-stream', buffer: file },
    { name: '空文件 1.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) }]);
  await ready('上传完成 · 空文件 1.bin');
  const download = page.getByRole('dialog', { name: 'sz · 下载文件' });
  await send('"' + sz + '" ' + name + ' *.bin');
  for (const [fileName, expected] of [[name, file], ['空文件 1.bin', Buffer.alloc(0)]]) {
    await download.getByText(fileName, { exact: true }).waitFor();
    const event = page.waitForEvent('download');
    await download.getByText('下载文件', { exact: true }).click();
    const result = await event;
    assert.equal(result.suggestedFilename(), fileName);
    assert.deepEqual(await readFile(await result.path()), expected);
    const reused = await page.evaluate(async url => (await fetch(url)).status, result.url());
    assert.equal(reused, 410);
  }
  await ready('下载完成 · 空文件 1.bin');
  await send('"' + sz + '" ' + name);
  await download.getByRole('button', { name: '取消', exact: true }).click();
  await ready('传输已取消');
  await send('echo $((123 + 456))');
  await output('579');
  assert.doesNotMatch(await log(), /\x18B0[01][0-9a-f]{12}/i);
  assert.deepEqual(errors, []);
  console.log('PASS: HTTP browser uploads, byte-verified downloads, empty file, one-use URL, cancel and shell recovery', dockerPort ? 'Docker' : 'SSH');
} catch (error) {
  if (page) console.error('Terminal:', JSON.stringify(await page.evaluate(() => window.fixtureLog?.slice(-400)).catch(() => '')));
  throw error;
} finally {
  await browser?.close();
  await web?.close();
  await remote?.close();
  await rm(root, { recursive: true, force: true });
}
