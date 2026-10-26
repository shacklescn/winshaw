import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, symlink, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileService, safeChildPath } from '../src/main/files';
import ssh2 from 'ssh2';
import { startTestServer } from './helpers/ssh-server';
import net from 'node:net';

const files = new FileService(async () => { throw new Error('Unexpected remote access'); });
const local = (file: string) => ({ side: 'local' as const, path: file });
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'winshaw-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('safeChildPath rejects remote traversal names on every platform', () => {
  for (const name of ['..', '.', '../escape', '/escape', 'a/b', 'a\\b', 'C:\\escape', 'bad\0name', '']) {
    assert.throws(() => safeChildPath('/tmp/download', name), /name|path|路径|名称/i, name);
  }
  assert.equal(safeChildPath('/tmp/download', '中文 空格.txt'), '/tmp/download/中文 空格.txt');
});

test('local listing and mutations preserve Unicode names and distinguish symlinks', async t => {
  const root = await fixture(t);
  await writeFile(path.join(root, '中文 空格.txt'), 'hello');
  await mkdir(path.join(root, 'folder'));
  await symlink(path.join(root, 'folder'), path.join(root, 'link'));
  const listing = await files.list(local(root));
  assert.equal(listing.entries.find(e => e.name === '中文 空格.txt')?.size, 5);
  assert.equal(listing.entries.find(e => e.name === 'link')?.type, 'symlink');
  assert.equal(listing.entries.find(e => e.name === 'folder')?.type, 'directory');
  await files.mutate({ kind: 'mkdir', location: local(path.join(root, '新目录')) });
  await files.mutate({ kind: 'rename', location: local(path.join(root, '中文 空格.txt')), newPath: path.join(root, 'renamed') });
  await files.mutate({ kind: 'chmod', location: local(path.join(root, 'renamed')), mode: 0o600 });
  assert.equal((await lstat(path.join(root, 'renamed'))).mode & 0o777, 0o600);
  await assert.rejects(files.mutate({ kind: 'chmod', location: local(root), mode: 0o10000 }), /mode|权限/i);
  await assert.rejects(files.mutate({ kind: 'delete', location: local('/') }), /root|根目录/i);
});

test('recursive delete never follows directory symlinks', async t => {
  const root = await fixture(t);
  const outside = path.join(root, 'outside');
  const selected = path.join(root, 'selected');
  await mkdir(outside); await mkdir(selected);
  await writeFile(path.join(outside, 'keep'), 'safe');
  await symlink(outside, path.join(selected, 'link'));
  await files.mutate({ kind: 'delete', location: local(selected) });
  assert.equal(await readFile(path.join(outside, 'keep'), 'utf8'), 'safe');
});

test('unsupported Unix sockets do not prevent browsing other files', async t => {
  const root = await fixture(t);
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path.join(root, 'socket'), resolve); });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await writeFile(path.join(root, 'regular'), 'keep browsing');
  const listing = await files.list(local(root));
  assert.equal(listing.entries.find(e => e.name === 'regular')?.type, 'file');
  assert.equal(listing.entries.some(e => e.name === 'socket'), false);
});

test('text editor saves content and rejects conflicts without losing existing data', async t => {
  const root = await fixture(t); const file = path.join(root, 'text');
  await writeFile(file, 'original 中文');
  const document = await files.readText(local(file));
  const saved = await files.writeText({ ...document, content: 'edited 中文' });
  assert.equal(saved.content, 'edited 中文');
  await writeFile(file, 'external update with different size');
  await assert.rejects(files.writeText({ ...saved, content: 'must not overwrite' }), /conflict|冲突/i);
  assert.equal(await readFile(file, 'utf8'), 'external update with different size');
});

test('text editor rejects binary and over-limit files', async t => {
  const root = await fixture(t); const file = path.join(root, 'data');
  await writeFile(file, Buffer.from([0, 1, 2]));
  await assert.rejects(files.readText(local(file)), /binary|二进制/i);
  await writeFile(file, Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  await assert.rejects(files.readText(local(file)), /large|2 MiB|大小/i);
});

test('structured SFTP supports Unicode browsing, mutation and conflict-aware editing', async t => {
  const server = await startTestServer();
  const client = new ssh2.Client(); client.on('error', () => {});
  t.after(async () => { client.end(); await server.close(); });
  await new Promise<void>((resolve, reject) => { client.once('ready', resolve); client.once('error', reject); client.connect({ host: server.host, port: server.port, username: server.username, password: server.password }); });
  const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  const remote = (name: string) => ({ side: 'remote' as const, path: name, connectionId: 'fixture' });
  const service = new FileService(async () => sftp);
  await writeFile(path.join(server.root, '中文 文本.txt'), 'original');
  await mkdir(path.join(server.root, 'outside'));
  await writeFile(path.join(server.root, 'outside', 'keep'), 'safe');
  await service.mutate({ kind: 'mkdir', location: remote('/selected') });
  await symlink(path.join(server.root, 'outside'), path.join(server.root, 'selected', 'link'));
  const listing = await service.list(remote('/'));
  assert.ok(listing.entries.some(e => e.name === '中文 文本.txt' && e.type === 'file'));
  assert.equal((await service.list(remote('/selected'))).entries[0].type, 'symlink');
  const document = await service.readText(remote('/中文 文本.txt'));
  const saved = await service.writeText({ ...document, content: 'edited 中文' });
  assert.equal(saved.content, 'edited 中文');
  await writeFile(path.join(server.root, '中文 文本.txt'), 'external change');
  await assert.rejects(service.writeText({ ...saved, content: 'keep UI text' }), /conflict|冲突/i);
  await service.mutate({ kind: 'rename', location: remote('/中文 文本.txt'), newPath: '/renamed.txt' });
  await service.mutate({ kind: 'chmod', location: remote('/renamed.txt'), mode: 0o640 });
  assert.equal((await lstat(path.join(server.root, 'renamed.txt'))).mode & 0o777, 0o640);
  await service.mutate({ kind: 'delete', location: remote('/selected') });
  assert.equal(await readFile(path.join(server.root, 'outside', 'keep'), 'utf8'), 'safe');
});
