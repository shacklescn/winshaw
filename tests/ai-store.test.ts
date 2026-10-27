import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIStore } from '../src/main/ai-store';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'winshaw-ai-store-'));
  const secrets = new Map<string, string>();
  let failEncrypt = false, failDecrypt = false, decrypts = 0;
  const codec = {
    async encrypt(text: string) { if (failEncrypt) throw new Error(`keychain ${text}`); const token = `opaque-${secrets.size}`; secrets.set(token, text); return Buffer.from(token); },
    async decrypt(buffer: Buffer) { decrypts++; if (failDecrypt) throw new Error('keychain unavailable'); const text = secrets.get(buffer.toString()); if (!text) throw new Error('unknown ciphertext'); return text; }
  };
  return { directory, codec, secrets, failEncryption() { failEncrypt = true; }, failDecryption() { failDecrypt = true; }, decrypts: () => decrypts, cleanup() { rmSync(directory, { recursive: true, force: true }); } };
}
const config = { provider: 'compatible' as const, baseUrl: 'https://api.example.test/v1', model: 'example-model' };
function disk(directory: string) { return readdirSync(directory).map(name => readFileSync(join(directory, name), 'utf8')).join('\n'); }

test('stores opaque encrypted key, exposes only public config, and restores once', async () => {
  const f = fixture();
  try {
    const store = new AIStore(f.directory, f.codec); await store.initialize();
    assert.deepEqual(store.read(), { provider: 'compatible', baseUrl: 'https://api.openai.com/v1', model: '', hasApiKey: false });
    const saved = await store.save({ ...config, apiKey: 'sk-sensitive-value', unexpected: 'discard' } as any);
    assert.deepEqual(saved, { ...config, hasApiKey: true });
    assert.equal(store.getSecret(), 'sk-sensitive-value');
    assert.ok(!JSON.stringify(saved).includes('sk-sensitive-value'));
    assert.ok(!disk(f.directory).includes('sk-sensitive-value'));
    assert.ok(!disk(f.directory).includes('unexpected'));
    assert.ok(disk(f.directory).includes(Buffer.from('opaque-0').toString('base64')));
    for (const name of readdirSync(f.directory)) assert.equal(statSync(join(f.directory, name)).mode & 0o777, 0o600);
    const restored = new AIStore(f.directory, f.codec); await Promise.all([restored.initialize(), restored.initialize()]);
    assert.equal(restored.getSecret(), 'sk-sensitive-value'); assert.equal(f.decrypts(), 1);
    const copy = restored.read(); copy.model = 'changed'; assert.equal(restored.read().model, 'example-model');
    await restored.save({ ...config, clearApiKey: true });
    assert.equal(restored.getSecret(), undefined); assert.equal(restored.read().hasApiKey, false);
    const cleared = new AIStore(f.directory, f.codec); await cleared.initialize(); assert.equal(cleared.getSecret(), undefined);
  } finally { f.cleanup(); }
});

test('decrypt failure preserves ciphertext and key presence, blocks silent destination reuse', async () => {
  const f = fixture();
  try {
    const store = new AIStore(f.directory, f.codec); await store.save({ ...config, apiKey: 'old-secret' }); const original = disk(f.directory);
    f.failDecryption(); const locked = new AIStore(f.directory, f.codec); await locked.initialize();
    assert.equal(locked.getSecret(), undefined); assert.equal(locked.read().hasApiKey, true); assert.equal(disk(f.directory), original);
    await assert.rejects(locked.save({ ...config, baseUrl: 'https://different.test/v1' }), /密钥/);
    await assert.rejects(locked.save({ ...config, provider: 'ollama' }), /密钥/);
    await locked.save({ ...config, model: 'another-model' }); assert.ok(disk(f.directory).includes(Buffer.from('opaque-0').toString('base64')));
    await locked.save({ ...config, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', clearApiKey: true });
    assert.equal(locked.read().hasApiKey, false);
  } finally { f.cleanup(); }
});

test('encryption failure leaves old config, ciphertext and in-memory key intact', async () => {
  const f = fixture();
  try {
    const store = new AIStore(f.directory, f.codec); await store.save({ ...config, apiKey: 'old-secret' }); const original = disk(f.directory);
    f.failEncryption(); const error = await store.save({ ...config, baseUrl: 'https://replacement.test/v1', apiKey: 'new-sensitive-secret' }).catch(error => error);
    assert.ok(error instanceof Error); assert.ok(!error.message.includes('new-sensitive-secret'));
    assert.equal(store.getSecret(), 'old-secret'); assert.equal(store.read().baseUrl, config.baseUrl); assert.equal(disk(f.directory), original);
    await assert.rejects(store.save({ ...config, baseUrl: 'https://replacement.test/v1', apiKey: '' }), /密钥/);
  } finally { f.cleanup(); }
});

test('validates destination, model, key and allows only loopback plain HTTP', async () => {
  const f = fixture();
  try {
    const store = new AIStore(f.directory, f.codec);
    for (const baseUrl of ['http://remote.test/v1', 'file:///tmp/key', 'https://user:password@host/v1', 'https://host/v1?x=1', 'https://host/v1#fragment', 'http://localhost.remote.test/v1', 'http://127.0.0.2/v1', 'https://host/v1?']) {
      await assert.rejects(store.save({ ...config, baseUrl }), /AI/, baseUrl);
    }
    for (const patch of [{ provider: 'other' }, { model: 'bad\nmodel' }, { apiKey: 'bad\nkey' }, { model: 'x'.repeat(257) }, { clearApiKey: 'yes' }, { apiKey: 'new', clearApiKey: true }]) {
      await assert.rejects(store.save({ ...config, ...patch } as any));
    }
    for (const baseUrl of ['http://localhost:11434/v1/', 'http://127.0.0.1/v1', 'http://[::1]:11434/v1', 'https://example.test/v1']) {
      assert.equal((await store.save({ ...config, baseUrl })).baseUrl, baseUrl.replace(/\/$/, ''));
    }
  } finally { f.cleanup(); }
});

test('explicit replacement changes destination and survives restart; concurrent saves keep the latest key', async () => {
  const f = fixture();
  try {
    const store = new AIStore(f.directory, f.codec);
    await store.save({ ...config, apiKey: 'first-secret' });
    await Promise.all([
      store.save({ ...config, baseUrl: 'https://next.test/v1', apiKey: 'replacement-secret' }),
      store.save({ ...config, baseUrl: 'https://next.test/v1', model: 'latest-model' })
    ]);
    const restored = new AIStore(f.directory, f.codec); await restored.initialize();
    assert.deepEqual(restored.read(), { provider: 'compatible', baseUrl: 'https://next.test/v1', model: 'latest-model', hasApiKey: true });
    assert.equal(restored.getSecret(), 'replacement-secret'); assert.ok(!disk(f.directory).includes('replacement-secret'));
  } finally { f.cleanup(); }
});
