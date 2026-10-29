import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { confirmHostKey } from '../src/main/host-trust';

const request = { host: 'rebuilt.test', port: 22, fingerprint: 'SHA256:NewServer' };
const endpoint = 'rebuilt.test:22', previous = 'SHA256:OldServer';
function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'winshaw-host-trust-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, store: new Store(directory) };
}
const answer = (response: number) => ({ response, checkboxChecked: false });

test('unchanged host connects without a prompt and first-use trust still requires confirmation', async t => {
  const { store, directory } = fixture(t);
  assert.equal(await confirmHostKey(store, request, async () => answer(0)), false);
  assert.deepEqual(store.knownHosts(), {});
  assert.equal(await confirmHostKey(store, request, async options => {
    assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0);
    assert.ok(options.detail?.includes(request.fingerprint)); return answer(1);
  }), true);
  assert.equal(new Store(directory).knownHosts()[endpoint], request.fingerprint);
  assert.equal(await confirmHostKey(store, request, async () => { assert.fail('unchanged keys need no confirmation'); }), true);
});

test('changed host offers old and new fingerprints; cancel or dismiss preserves the old record', async t => {
  const { store, directory } = fixture(t); store.trustHost(endpoint, previous);
  const before = readFileSync(join(directory, 'hosts.json'), 'utf8');
  for (const response of [0, -1, 2]) assert.equal(await confirmHostKey(store, request, async options => {
    assert.equal(options.type, 'warning'); assert.equal(options.title, '主机指纹已改变');
    assert.equal(options.defaultId, 0); assert.equal(options.cancelId, 0);
    assert.deepEqual(options.buttons, ['取消连接', '信任新指纹并连接']);
    assert.ok(options.detail?.includes(previous)); assert.ok(options.detail?.includes(request.fingerprint));
    return answer(response);
  }), false);
  assert.equal(store.knownHosts()[endpoint], previous);
  assert.equal(readFileSync(join(directory, 'hosts.json'), 'utf8'), before);
});

test('explicitly trusting a changed key replaces the persisted record and permits this connection', async t => {
  const { store, directory } = fixture(t); store.trustHost(endpoint, previous);
  const accepted = await confirmHostKey(store, request, async () => answer(1));
  assert.equal(accepted, true);
  assert.equal(store.knownHosts()[endpoint], request.fingerprint);
  assert.equal(new Store(directory).knownHosts()[endpoint], request.fingerprint);
});

test('a failed fingerprint write keeps the previous in-memory trust and rejects the connection', async t => {
  const { store, directory } = fixture(t); store.trustHost(endpoint, previous);
  rmSync(join(directory, 'hosts.json')); mkdirSync(join(directory, 'hosts.json'));
  await assert.rejects(confirmHostKey(store, request, async () => answer(1)));
  assert.equal(store.knownHosts()[endpoint], previous);
});

test('a concurrent trust change is shown again before replacing the newer record', async t => {
  const { store } = fixture(t); store.trustHost(endpoint, previous);
  let prompts = 0;
  assert.equal(await confirmHostKey(store, request, async options => {
    if (++prompts === 1) { store.trustHost(endpoint, 'SHA256:OtherConfirmedServer'); return answer(1); }
    assert.ok(options.detail?.includes('SHA256:OtherConfirmedServer')); return answer(0);
  }), false);
  assert.equal(prompts, 2); assert.equal(store.knownHosts()[endpoint], 'SHA256:OtherConfirmedServer');
});
