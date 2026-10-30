import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
const fixture = await startTestServer();
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-file-drag-'));
const local = path.join(profile, 'local');
const otherLocal = path.join(profile, 'other-local');
const uploadBytes = Buffer.from([0, 1, 2, 3, 0xff, 0x80, 0x40]);
const downloadBytes = Buffer.from('remote drag download 中文\n');
await mkdir(path.join(local, 'upload-folder'), { recursive: true });
await mkdir(otherLocal);
await mkdir(path.join(fixture.root, 'download-folder'));
await writeFile(path.join(local, 'upload.bin'), uploadBytes);
await writeFile(path.join(local, 'upload-folder', 'nested.txt'), 'drag nested upload\n');
await writeFile(path.join(otherLocal, 'other.txt'), 'other location');
await writeFile(path.join(fixture.root, 'download.txt'), downloadBytes);
await writeFile(path.join(fixture.root, 'download-folder', 'nested.txt'), 'drag nested download\n');
let app;
const errors = [];
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const connection = await page.evaluate(async fixture => {
    const session = { id: 'drag-fixture', name: 'Drag fixture', host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', group: '', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] };
    await window.winshaw.saveSession(session);
    return window.winshaw.connect(session.id, { password: fixture.password });
  }, { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password });
  await waitUntil(() => page.evaluate(async id => (await window.winshaw.bootstrap()).connections.some(item => item.id === id && item.status === 'ready'), connection.id), 'drag fixture SSH ready');
  await page.locator('.workspace-switch button').nth(1).click();
  const localPane = page.locator('.file-pane').nth(0);
  const remotePane = page.locator('.file-pane').nth(1);
  const row = (pane, name) => pane.getByRole('row').filter({ hasText: name });
  const setLocal = async directory => {
    await localPane.getByLabel('本地路径', { exact: true }).fill(directory);
    await localPane.getByLabel('本地路径', { exact: true }).press('Enter');
    await page.waitForFunction(() => { const pane = document.querySelectorAll('.file-pane')[0]; return pane.querySelector('[role="grid"]').getAttribute('aria-busy') === 'false'; });
  };
  await setLocal(local);
  await row(localPane, 'upload.bin').waitFor();
  await row(remotePane, 'download.txt').waitFor();
  // This is the first feature assertion: the old dist fails here before any drag runs.
  assert.equal(await row(localPane, 'upload.bin').evaluate(element => element.draggable), true, 'file rows must be draggable for pane-to-pane transfer');
  assert.equal(await row(remotePane, 'download.txt').evaluate(element => element.draggable), true, 'remote rows must be draggable for downloading');
  const queue = () => page.evaluate(async () => (await window.winshaw.bootstrap()).transfers);
  const startDrag = async source => {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent('dragstart', { dataTransfer });
    assert.equal(await dataTransfer.evaluate(data => data.types.includes('application/x-winshaw-file-drag')), true, 'dragstart registers an internal opaque token');
    return dataTransfer;
  };
  const endDrag = async (source, dataTransfer) => {
    if (await source.count()) await source.dispatchEvent('dragend', { dataTransfer });
    await dataTransfer.dispose();
  };
  const drop = async (source, destination, expected) => {
    const dataTransfer = await startDrag(source);
    await destination.dispatchEvent('dragover', { dataTransfer });
    await destination.getByText(expected, { exact: true }).waitFor();
    assert.equal(await destination.evaluate(element => element.classList.contains('dragging')), true, 'valid opposite pane highlights as a drop target');
    await destination.dispatchEvent('drop', { dataTransfer });
    await endDrag(source, dataTransfer);
  };
  const confirm = async (direction, count) => {
    const modal = page.getByRole('dialog');
    await modal.getByText(`准备${direction} ${count} 个文件或文件夹。`, { exact: true }).waitFor();
    await modal.getByRole('button', { name: '加入传输队列', exact: true }).click();
    await modal.waitFor({ state: 'hidden' });
    await waitUntil(async () => { const tasks = await queue(); return tasks.length > 0 && tasks.every(item => item.status === 'completed'); }, `${direction} drag queue completion`);
  };
  const cancelled = await startDrag(row(localPane, 'upload.bin'));
  await remotePane.dispatchEvent('dragover', { dataTransfer: cancelled });
  await remotePane.getByText('松开以上传到当前目录', { exact: true }).waitFor();
  assert.equal(await remotePane.evaluate(element => element.classList.contains('dragging')), true);
  await endDrag(row(localPane, 'upload.bin'), cancelled);
  await waitUntil(() => remotePane.evaluate(element => !element.classList.contains('dragging')), 'dragend clears opposite-pane highlight without dragleave');
  await row(localPane, 'upload.bin').click();
  await row(localPane, 'upload-folder').click({ modifiers: ['Meta'] });
  await drop(row(localPane, 'upload.bin'), remotePane, '松开以上传到当前目录');
  assert.equal((await queue()).length, 0, 'drag only opens confirmation before queue changes');
  await confirm('上传', 2);
  assert.deepEqual(await readFile(path.join(fixture.root, 'upload.bin')), uploadBytes, 'real SFTP upload preserves exact binary bytes');
  assert.equal(await readFile(path.join(fixture.root, 'upload-folder', 'nested.txt'), 'utf8'), 'drag nested upload\n');

  await row(remotePane, 'download.txt').click();
  await row(remotePane, 'download-folder').click({ modifiers: ['Meta'] });
  const completedUploads = (await queue()).length;
  await drop(row(remotePane, 'download.txt'), localPane, '松开以下载到当前目录');
  assert.equal((await queue()).length, completedUploads, 'download also waits for conflict confirmation');
  await confirm('下载', 2);
  assert.deepEqual(await readFile(path.join(local, 'download.txt')), downloadBytes);
  assert.equal(await readFile(path.join(local, 'download-folder', 'nested.txt'), 'utf8'), 'drag nested download\n');

  // Dragging an unselected row uses that row, not a stale selection elsewhere.
  await row(localPane, 'upload.bin').click();
  await drop(row(localPane, 'upload-folder'), remotePane, '松开以上传到当前目录');
  await page.getByRole('dialog').getByText('准备上传 1 个文件或文件夹。', { exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog').locator('.transfer-preview strong').textContent(), 'upload-folder');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();

  const assertIgnored = async (source, destination, between) => {
    const before = (await queue()).length;
    const dataTransfer = await startDrag(source);
    if (between) await between();
    await destination.dispatchEvent('dragover', { dataTransfer });
    assert.equal(await destination.evaluate(element => element.classList.contains('dragging')), false, 'invalid or expired drag does not highlight');
    await destination.dispatchEvent('drop', { dataTransfer });
    await endDrag(source, dataTransfer);
    assert.equal(await page.getByRole('dialog').count(), 0, 'invalid drag cannot open transfer confirmation');
    assert.equal((await queue()).length, before, 'invalid drag cannot enqueue transfers');
  };
  await assertIgnored(row(localPane, 'upload.bin'), localPane);
  await assertIgnored(row(localPane, 'upload.bin'), remotePane, () => setLocal(otherLocal));
  await setLocal(local); await row(localPane, 'upload.bin').waitFor();
  await assertIgnored(row(localPane, 'upload.bin'), remotePane, async () => {
    await localPane.getByRole('button', { name: '刷新目录', exact: true }).click();
    await row(localPane, 'upload.bin').waitFor();
  });
  await assertIgnored(row(localPane, 'upload.bin'), remotePane, async () => {
    await remotePane.getByLabel('远端路径', { exact: true }).fill('/download-folder');
    await remotePane.getByLabel('远端路径', { exact: true }).press('Enter');
    await row(remotePane, 'nested.txt').waitFor();
  });
  await remotePane.getByLabel('远端路径', { exact: true }).fill('/');
  await remotePane.getByLabel('远端路径', { exact: true }).press('Enter');
  await row(remotePane, 'download.txt').waitFor();
  const forged = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['untrusted'], 'untrusted.txt'));
    data.setData('application/x-winshaw-file-drag', JSON.stringify({ side: 'local', path: '/etc/passwd', connectionId: 'forged' }));
    return data;
  });
  await remotePane.dispatchEvent('dragover', { dataTransfer: forged });
  await remotePane.dispatchEvent('drop', { dataTransfer: forged });
  await forged.dispose();
  assert.equal(await page.getByRole('dialog').count(), 0, 'external custom MIME payload is never accepted as source paths');
  await assertIgnored(row(remotePane, 'download.txt'), localPane, async () => {
    await page.evaluate(id => window.winshaw.disconnect(id), connection.id);
    await waitUntil(() => page.evaluate(async id => (await window.winshaw.bootstrap()).connections.some(item => item.id === id && item.status !== 'ready'), connection.id), 'remote source disconnect');
    await remotePane.getByText('连接后浏览远端文件', { exact: true }).waitFor();
  });
  assert.deepEqual(errors, [], 'no renderer errors');
  console.log('PASS: real Electron dragstart/drop, multi-file and directory upload/download, confirmation before queue, exact SFTP bytes, unselected row, same-side rejection, expired source/destination path/refresh, disconnected source, forged MIME plus Files rejection');
} finally {
  if (app) {
    const child = app.process();
    const exited = child.exitCode === null ? new Promise(resolve => child.once('exit', resolve)) : Promise.resolve();
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await exited;
  }
  await fixture.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
