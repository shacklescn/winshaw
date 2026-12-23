import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { startReadlineServer } from '../tests/helpers/readline-server.ts';
import { waitUntil } from './test-utils.ts';

const remote = await startReadlineServer({ prompt: 'remote$ ' });
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-lrzsz-'));
const sz = process.env.WINSHAW_SZ || 'sz';
const rz = process.env.WINSHAW_RZ || 'rz';
const fileName = 'spark-examples_2.11-2.2.1.jar';
const file = randomBytes(2 * 1024 * 1024 + 257);
const empty = '空文件 1.bin';
const received = path.join(profile, fileName);
const uploadPath = path.join(profile, '上传 1.bin');
const emptyPath = path.join(profile, empty);
let app;
try {
  const folder = path.join(remote.root, 'var/lib/kubelet/pods', '0'.repeat(36), 'volumes/kubernetes.io~nfs/pv-data/files/saved/resource', 'a'.repeat(36), 'b'.repeat(36), '2024-06-20');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, fileName), file);
  await writeFile(path.join(remote.root, fileName), file);
  await writeFile(path.join(remote.root, empty), '');
  await writeFile(uploadPath, file);
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || createRequire(import.meta.url)('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DEV: '0', WINSHAW_DATA_DIR: profile }
  });
  await app.evaluate(({ dialog }, paths) => {
    globalThis.offers = [];
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showSaveDialog = async (_window, options) => {
      globalThis.offers.push(options.defaultPath);
      const filePath = paths.downloads.shift();
      return { canceled: !filePath, filePath };
    };
    dialog.showOpenDialog = async () => {
      const filePaths = paths.uploads.shift() ?? [];
      return { canceled: !filePaths.length, filePaths };
    };
  }, { downloads: [received, emptyPath, received], uploads: [[uploadPath, emptyPath], [], [uploadPath, emptyPath], [uploadPath]] });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.session-manager-heading').waitFor();
  const id = await page.evaluate(async ({ host, port, username, password }) => {
    window.fixtureLog = '';
    window.winshaw.onEvent(event => {
      if (event.type !== 'terminal') return;
      window.fixtureLog += event.data;
      if (window.cancelAction && event.data.includes('[ZMODEM] ' + window.cancelAction + ' ')) {
        window.cancelAction = '';
        window.winshaw.terminalWrite(event.connectionId, '\x03');
      }
    });
    const session = await window.winshaw.saveSession({ id: crypto.randomUUID(), name: 'lrzsz', host, port, username,
      auth: 'password', group: '', color: '#6699ff', keepalive: 30, favorite: false, tags: [], tunnels: [], remotePath: '/' });
    return (await window.winshaw.connect(session.id, { password })).id;
  }, { host: remote.host, port: remote.port, username: remote.username, password: remote.password });
  const log = () => page.evaluate(() => window.fixtureLog);
  const run = async command => {
    await page.evaluate(({ id, command }) => {
      window.fixtureLog = '';
      window.winshaw.terminalWrite(id, command + '\r');
    }, { id, command });
    await waitUntil(async () => {
      const text = await log();
      assert.doesNotMatch(text, /\x18B0[01][0-9a-f]{12}/i, 'ZMODEM handshake leaked to the terminal');
      return text.endsWith('remote$ ');
    }, 'shell prompt returns after ' + command, 30000).catch(async error => {
      console.error('Terminal tail:', JSON.stringify((await log()).slice(-400)));
      throw error;
    });
    return log();
  };
  await waitUntil(async () => (await log()).endsWith('remote$ '), 'bash ready');
  const downloaded = await run(`"${sz}" "${folder}/${fileName}" *.bin`);
  assert.match(downloaded, /下载完成/);
  assert.deepEqual(await readFile(received), file);
  assert.equal((await readFile(emptyPath)).length, 0);
  assert.deepEqual((await app.evaluate(() => globalThis.offers)).map(name => path.basename(name)), [fileName, empty]);
  await rm(path.join(remote.root, empty));
  assert.match(await run(`"${rz}" -y`), /上传完成/);
  assert.deepEqual(await readFile(path.join(remote.root, path.basename(uploadPath))), file);
  assert.equal((await readFile(path.join(remote.root, empty))).length, 0);
  await writeFile(received, 'preserve');
  await page.evaluate(() => { window.cancelAction = '下载'; });
  const interrupted = await run(`"${sz}" "${fileName}"`);
  assert.match(interrupted, /取消/);
  assert.equal(await readFile(received, 'utf8'), 'preserve');
  assert.doesNotMatch(interrupted.slice(0, 300), /[�\x18\x08]/);
  assert.ok(interrupted.length < 800, 'pending binary data must not reach the terminal after Ctrl+C');
  assert.match(await run(`"${sz}" "${fileName}"`), /取消/);
  assert.match(await run('echo $((123 + 456))'), /579/);
  assert.match(await run(`"${rz}"`), /传输已取消/);
  assert.match(await run(`"${rz}"`), /远端已跳过/);
  await page.evaluate(() => { window.cancelAction = '上传'; });
  const stopped = await run(`"${rz}" -y`);
  assert.match(stopped, /传输已取消/);
  assert.doesNotMatch(stopped, /[�\x18\x08]/);
  assert.match(await run('echo $((111 + 666))'), /777/);
  assert.deepEqual(errors, []);
  console.log('PASS: real SSH PTY sz/rz, binary and empty files, Chinese names, multiple files, cancellation, shell recovery');
} finally {
  if (app) await app.close().catch(() => {});
  await remote.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
