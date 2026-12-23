import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSecretCodec } from '../src/server/crypto';
import { createWebServer } from '../src/server/app';
import { PromptBroker } from '../src/server/prompts';

test('container AES-256-GCM secret codec persists master key and rejects tampering', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'winshaw-crypto-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const codec1 = createSecretCodec(dir);
  const encrypted = await codec1.encrypt('super-secret-value-中文');
  assert.equal(encrypted.toString('utf8').includes('super-secret'), false);
  // Second instance reloads the persisted .master.key and decrypts cleanly.
  const codec2 = createSecretCodec(dir);
  assert.equal(await codec2.decrypt(encrypted), 'super-secret-value-中文');
  // Tampering with ciphertext must fail authentication tag verification.
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(codec2.decrypt(tampered));
  // Explicit env secret derives a distinct key.
  const envCodec = createSecretCodec(dir, 'custom-passphrase');
  const envCipher = await envCodec.encrypt('env-secret');
  assert.equal(await createSecretCodec(dir, 'custom-passphrase').decrypt(envCipher), 'env-secret');
  await assert.rejects(codec2.decrypt(envCipher));
});

test('web server enforces password auth, CSRF header, health check, upload staging and download', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'winshaw-web-test-'));
  const staticDir = path.join(root, 'static');
  const dataDir = path.join(root, 'data');
  const localDir = path.join(root, 'workspace');
  t.after(() => rm(root, { recursive: true, force: true }));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(staticDir, { recursive: true });
  await mkdir(localDir, { recursive: true });
  await writeFile(path.join(staticDir, 'index.html'), '<!doctype html><title>winshaw</title>');
  await writeFile(path.join(localDir, 'hello.txt'), 'hello container');

  const srv = await createWebServer({ host: '127.0.0.1', port: 0, dataDir, localDir, staticDir, password: 'test-pass-123' });
  t.after(() => srv.close());

  // Healthz works without auth.
  const health = await fetch(`${srv.url}/healthz`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  // Unauthenticated RPC is rejected with 401.
  const unauth = await fetch(`${srv.url}/api/rpc/bootstrap`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1' }, body: '[]' });
  assert.equal(unauth.status, 401);

  // Wrong password fails with 401.
  const badLogin = await fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1' }, body: JSON.stringify({ password: 'wrong' }) });
  assert.equal(badLogin.status, 401);

  // Missing CSRF header is rejected with 403.
  const noCsrf = await fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-pass-123' }) });
  assert.equal(noCsrf.status, 403);

  // Valid login issues HttpOnly session cookie.
  const login = await fetch(`${srv.url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1' }, body: JSON.stringify({ password: 'test-pass-123' }) });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /winshaw_sid=[0-9a-f]+/);
  assert.match(setCookie, /HttpOnly/i);
  const cookie = setCookie.split(';')[0];

  // ZMODEM URLs require a valid session and a pending server-issued prompt.
  const zurl = srv.url + '/api/zmodem/download?id=expired';
  assert.equal((await fetch(zurl)).status, 401);
  assert.equal((await fetch(zurl, { headers: { Cookie: cookie } })).status, 410);
  const expiredUpload = await fetch(srv.url + '/api/upload', {
    method: 'POST', headers: {
      Cookie: cookie, 'X-Winshaw-Client': '1', 'X-Upload-Batch': 'expired',
      'X-Upload-Kind': 'zmodem', 'X-Upload-Path': 'example.jar',
    }, body: 'not accepted'
  });
  assert.equal(expiredUpload.status, 410);

  // Authenticated RPC succeeds and returns runtime: 'web'.
  const bootRes = await fetch(`${srv.url}/api/rpc/bootstrap`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1', Cookie: cookie }, body: '[]' });
  assert.equal(bootRes.status, 200);
  const boot = (await bootRes.json()).result;
  assert.equal(boot.runtime, 'web');
  assert.equal(boot.home, localDir);

  // Upload endpoint rejects path traversal and accepts clean paths.
  const badUp = await fetch(`${srv.url}/api/upload`, {
    method: 'POST',
    headers: { 'X-Winshaw-Client': '1', 'X-Upload-Batch': 'b1', 'X-Upload-Path': encodeURIComponent('../escape.txt'), Cookie: cookie },
    body: 'bad',
  });
  assert.equal(badUp.status, 400);

  const goodUp = await fetch(`${srv.url}/api/upload`, {
    method: 'POST',
    headers: { 'X-Winshaw-Client': '1', 'X-Upload-Batch': 'b1', 'X-Upload-Path': encodeURIComponent('nested/note.txt'), Cookie: cookie },
    body: 'uploaded payload',
  });
  assert.equal(goodUp.status, 200);
  const upData = await goodUp.json();
  assert.equal(await readFile(upData.path, 'utf8'), 'uploaded payload');

  // Download endpoint serves regular file as attachment.
  const dl = await fetch(`${srv.url}/api/download?path=${encodeURIComponent(path.join(localDir, 'hello.txt'))}`, { headers: { Cookie: cookie } });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'hello container');

  // Logout revokes cookie.
  const logout = await fetch(`${srv.url}/api/auth/logout`, { method: 'POST', headers: { 'X-Winshaw-Client': '1', Cookie: cookie } });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(`${srv.url}/api/rpc/bootstrap`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Winshaw-Client': '1', Cookie: cookie }, body: '[]' });
  assert.equal(afterLogout.status, 401);
});

test('rz accepts only handles issued for that prompt and rejects stale submissions', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'winshaw-prompts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const broker = new PromptBroker(() => {}, root);
  const first = new AbortController(), second = new AbortController();
  const a = broker.upload('first', first.signal);
  const b = broker.upload('second', second.signal);
  const [one, two] = broker.list();
  const staging = broker.stageUpload(one.id)!;
  const file = path.join(staging.dir, 'sample.jar');
  const key = staging.register(file);
  broker.respond(one.id, ['/etc/passwd']);
  broker.respond(two.id, [key]);
  broker.respond(one.id, [key, key]);
  assert.equal(broker.list().length, 2);
  broker.respond(one.id, [key]);
  assert.deepEqual(await a, [file]);
  assert.equal(staging.register(file), null);
  assert.equal(broker.stageUpload(one.id), null);
  first.abort();
  second.abort();
  assert.deepEqual(await b, []);
  assert.equal(broker.list().length, 0);
});

test('disconnect closes a pending sz confirmation without exposing a stream', async () => {
  const broker = new PromptBroker(() => {}, tmpdir());
  const controller = new AbortController();
  const saving = broker.download('session', 'example.jar', 1, controller.signal);
  broker.respond(broker.list()[0].id, true);
  assert.equal(broker.list().length, 1);
  controller.abort();
  assert.equal(await saving, null);
  assert.deepEqual(broker.list(), []);
});
