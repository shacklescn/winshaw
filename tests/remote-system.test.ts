import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, normalizeSession } from '../src/main/store';
import type { Session } from '../src/shared/types';

const sample: Session = { id: 'system-host', name: 'System fixture', group: '', host: 'example.test', port: 22, username: 'tester', auth: 'password', favorite: false, color: '#63d6b3', tags: [], keepalive: 30, remotePath: '.', tunnels: [] };
const ubuntu = { family: 'linux', distribution: 'ubuntu' } as const;

test('remote system cache survives restart and stale edits preserve the latest detected system', t => {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-system-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir); store.saveSession(sample);
  assert.equal(store.rememberRemoteSystem(sample, ubuntu), true);
  assert.deepEqual(new Store(dir).findSession(sample.id)?.remoteSystem, ubuntu);
  store.saveSession({ ...sample, name: 'Renamed', favorite: true });
  assert.deepEqual(store.findSession(sample.id)?.remoteSystem, ubuntu);
  store.rememberRemoteSystem(sample, { family: 'macos' });
  store.saveSession({ ...sample, remoteSystem: ubuntu, group: 'Edited while detecting' });
  assert.deepEqual(store.findSession(sample.id)?.remoteSystem, { family: 'macos' });
});

test('remote system records ignore unchanged, deleted and changed targets and clear on destination edits', t => {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-system-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir); store.saveSession(sample);
  store.rememberRemoteSystem(sample, ubuntu);
  assert.equal(store.rememberRemoteSystem(sample, ubuntu), false);
  store.saveSession({ ...sample, port: 2222, remoteSystem: ubuntu });
  assert.equal(store.findSession(sample.id)?.remoteSystem, undefined);
  assert.equal(store.rememberRemoteSystem(sample, ubuntu), false);
  const changed = store.findSession(sample.id)!; store.rememberRemoteSystem(changed, { family: 'windows' });
  store.saveSession({ ...changed, host: 'other.test' });
  assert.equal(store.findSession(sample.id)?.remoteSystem, undefined);
  store.deleteSession(sample.id);
  assert.equal(store.rememberRemoteSystem(sample, ubuntu), false);
});

test('metadata normalization drops invalid cache and import requires a fresh detection', t => {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-system-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(normalizeSession({ ...sample, remoteSystem: ubuntu }).remoteSystem, ubuntu);
  assert.equal(normalizeSession({ ...sample, remoteSystem: { family: 'unknown' } }).remoteSystem, undefined);
  assert.deepEqual(normalizeSession({ ...sample, remoteSystem: { family: 'linux', distribution: 'not-a-distro', command: 'evil' } }).remoteSystem, { family: 'linux' });
  assert.deepEqual(normalizeSession({ ...sample, remoteSystem: { family: 'macos', distribution: 'ubuntu' } }).remoteSystem, { family: 'macos' });
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ version: 1, sessions: [sample] }));
  const store = new Store(dir);
  assert.equal(store.findSession(sample.id)?.remoteSystem, undefined);
  const imported = store.importSessions(JSON.stringify([{ ...sample, remoteSystem: ubuntu }]), 'json');
  assert.equal(imported.sessions[0].remoteSystem, undefined);
});

test('failed remote system cache writes leave memory and persisted configuration unchanged', t => {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-system-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir); store.saveSession(sample);
  const before = store.read(), file = join(dir, 'state.json'), backup = join(dir, 'state.backup');
  const persisted = readFileSync(file, 'utf8'); renameSync(file, backup); mkdirSync(file);
  assert.throws(() => store.rememberRemoteSystem(sample, ubuntu));
  assert.deepEqual(store.read(), before);
  rmSync(file, { recursive: true }); renameSync(backup, file);
  assert.equal(readFileSync(file, 'utf8'), persisted);
});

test('remote system parser recognizes OS families and exact Linux IDs without evaluating release contents', async () => {
  const { parseRemoteSystem } = await import('../src/main/remote-system');
  const cases = [
    ['Darwin\n', { family: 'macos' }], ['FreeBSD\r\n', { family: 'freebsd' }],
    ['Linux\nID="ubuntu"\nID_LIKE=debian\n', ubuntu],
    ["Linux\r\nID='almalinux'\r\n", { family: 'linux', distribution: 'almalinux' }],
    ['Linux\nID=opensuse-tumbleweed\n', { family: 'linux', distribution: 'opensuse' }],
    ['Linux\nID=unlisted\nID_LIKE=ubuntu\n', { family: 'linux' }],
    ['Linux\nID="$(touch /tmp/never-execute)"\n', { family: 'linux' }],
    ['Linux\nID=ubuntu;evil\n', { family: 'linux' }],
    ['MINGW64_NT-10.0\n', { family: 'windows' }], ['Win32NT\r\n', { family: 'windows' }],
    ['OpenBSD\n', undefined], ['banner mentions Linux\n', undefined], ['', undefined]
  ] as const;
  for (const [output, expected] of cases) assert.deepEqual(parseRemoteSystem(output), expected, output);
  for (const distribution of ['ubuntu', 'debian', 'fedora', 'rhel', 'centos', 'rocky', 'almalinux', 'alpine', 'arch', 'opensuse', 'sles', 'kali', 'raspbian']) {
    assert.deepEqual(parseRemoteSystem(`Linux\nID=${distribution}\n`), { family: 'linux', distribution });
  }
});
