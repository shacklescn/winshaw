import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import { SSHKeyStore } from '../src/main/key-store';

const plain = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'sec1', format: 'pem' }).toString();
const passphrase = 'vault-fixture:passphrase-only';
const encrypted = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase }).toString();
const ed25519 = readFileSync(new URL('./fixtures/ed25519-leading-zero.TEST-ONLY.key', import.meta.url), 'utf8');
const edPassphrase = 'fixture-passphrase';
const fromText = (name = 'Fixture', text = plain) => ({ name, source: { kind: 'text' as const, text } });
// Real authenticated encryption makes plaintext/ciphertext and wrong-codec checks meaningful.
function secretCodec() {
  const key = randomBytes(32); const calls = { encrypt: 0, decrypt: 0 };
  return { calls,
    encrypt: async (text: string) => { calls.encrypt++; const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const body = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), body]); },
    decrypt: async (data: Buffer) => { calls.decrypt++; const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); decipher.setAuthTag(data.subarray(12, 28)); return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString(); }
  };
}
function directory(t: { after(fn: () => void): void }) { const dir = mkdtempSync(join(tmpdir(), 'winshaw-key-vault-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
function envelope(patch: { count?: number; rounds?: number; truncated?: boolean }) {
  const raw = Buffer.from(ed25519.trim().split('\n').slice(1, -1).join(''), 'base64');
  let position = Buffer.from('openssh-key-v1\0').length;
  for (let index = 0; index < 2; index++) position += 4 + raw.readUInt32BE(position);
  const optionsLength = raw.readUInt32BE(position); position += 4;
  const optionsStart = position;
  if (patch.rounds !== undefined) raw.writeUInt32BE(patch.rounds, optionsStart + 4 + raw.readUInt32BE(optionsStart));
  position += optionsLength;
  if (patch.count !== undefined) raw.writeUInt32BE(patch.count, position);
  const data = patch.truncated ? raw.subarray(0, position + 2) : raw;
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${data.toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

test('stores only ciphertext and public metadata, restores without decrypting at initialization', async t => {
  const dir = directory(t), crypto = secretCodec(); const store = new SSHKeyStore(dir, crypto);
  const saved = await store.import({ ...fromText(' Encrypted ', encrypted), passphrase, rememberPassphrase: true });
  assert.equal(saved.name, 'Encrypted'); assert.equal(saved.algorithm, 'ssh-rsa'); assert.equal(saved.encrypted, true); assert.equal(saved.hasSavedPassphrase, true);
  assert.match(saved.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  const publicText = JSON.stringify([saved, store.list(), store.get(saved.id)]);
  const disk = readFileSync(join(dir, 'ssh-keys.json'), 'utf8');
  for (const text of [publicText, disk]) { assert.equal(text.includes('-----BEGIN'), false); assert.equal(text.includes(passphrase), false); }
  saved.name = 'caller-mutated'; store.list()[0].name = 'also-mutated';
  assert.equal(store.get(saved.id)?.name, 'Encrypted');
  const before = crypto.calls.decrypt; const restored = new SSHKeyStore(dir, crypto); await restored.initialize();
  assert.equal(crypto.calls.decrypt, before, 'startup lists metadata without decrypting materials');
  const resolved = await restored.resolve(saved.id);
  assert.equal(resolved.privateKey === encrypted, true); assert.equal(resolved.passphrase === passphrase, true);
  assert.equal(statSync(join(dir, 'ssh-keys.json')).mode & 0o777, 0o600);
});

test('keeps encrypted-key passphrases only when explicitly requested', async t => {
  const store = new SSHKeyStore(directory(t), secretCodec());
  const saved = await store.import({ ...fromText('Ask each time', encrypted), passphrase });
  assert.equal(saved.encrypted, true); assert.equal(saved.hasSavedPassphrase, false);
  const resolved = await store.resolve(saved.id);
  assert.equal(resolved.privateKey === encrypted, true); assert.equal(resolved.passphrase, undefined);
});

test('accepts RSA, ECDSA and encrypted leading-zero Ed25519 as private keys', async t => {
  const store = new SSHKeyStore(directory(t), secretCodec());
  for (const [name, text, phrase, algorithm] of [['RSA', plain, undefined, 'ssh-rsa'], ['ECDSA', ec, undefined, 'ecdsa-sha2-nistp256'], ['Ed25519', ed25519, edPassphrase, 'ssh-ed25519']] as const) {
    const saved = await store.import({ ...fromText(name, text), passphrase: phrase });
    assert.equal(saved.algorithm, algorithm); assert.equal((await store.resolve(saved.id)).privateKey === text, true);
  }
});

test('imports bounded regular files and exports exact original bytes with mode 0600 even over 0644', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec());
  const original = `\uFEFF  ${plain.replaceAll('\n', '\r\n')}  \r\n`;
  const source = join(dir, '源 私钥.pem'), destination = join(dir, '导出 private key.pem');
  writeFileSync(source, original, { mode: 0o640 });
  const saved = await store.import({ name: 'File', source: { kind: 'file', path: source } });
  writeFileSync(destination, 'previous file', { mode: 0o644 });
  await store.export(saved.id, destination);
  assert.equal(readFileSync(destination).equals(Buffer.from(original)), true);
  assert.equal(statSync(destination).mode & 0o777, 0o600);
  assert.equal(statSync(source).mode & 0o777, 0o640, 'import does not mutate the source file');
});

test('exports original encrypted material without its separately remembered passphrase', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec());
  const saved = await store.import({ ...fromText('Encrypted', encrypted), passphrase, rememberPassphrase: true });
  const destination = join(dir, 'export.key'); await store.export(saved.id, destination);
  assert.equal(readFileSync(destination, 'utf8') === encrypted, true);
  const parsed = ssh2.utils.parseKey(readFileSync(destination)); assert.equal(parsed instanceof Error, true, 'export retains original SSH encryption');
});

test('rejects public keys, wrong passphrases and concatenated keys without persisting or leaking input', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec());
  const publicKey = ssh2.utils.parseKey(plain); assert.equal(publicKey instanceof Error, false);
  const pub = publicKey instanceof Error ? '' : `ssh-rsa ${publicKey.getPublicSSH().toString('base64')}`;
  for (const text of [pub, 'invalid-private-material:marker', plain + plain]) {
    await assert.rejects(store.import(fromText('Rejected', text)), error => { assert.equal(String(error).includes(text), false); return true; });
  }
  await assert.rejects(store.import({ ...fromText('Rejected encrypted', encrypted), passphrase: 'wrong-passphrase:marker' }), error => { assert.equal(String(error).includes('wrong-passphrase:marker'), false); return true; });
  assert.deepEqual(store.list(), []);
});

test('preflights multi-key, truncated and excessive-bcrypt OpenSSH envelopes before expensive parsing', async t => {
  const store = new SSHKeyStore(directory(t), secretCodec());
  for (const text of [envelope({ count: 2 }), envelope({ count: 0 }), envelope({ truncated: true }), envelope({ rounds: 0 }), envelope({ rounds: 0xffffffff })]) {
    await assert.rejects(store.import({ ...fromText('Rejected envelope', text), passphrase: edPassphrase }));
  }
  assert.deepEqual(store.list(), []);
  assert.equal((await store.import({ ...fromText('Default rounds', ed25519), passphrase: edPassphrase })).algorithm, 'ssh-ed25519');
});

test('validates names and limits without creating partial keys; duplicate fingerprints can have distinct names', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec());
  const first = await store.import(fromText('First')); const disk = readFileSync(join(dir, 'ssh-keys.json'), 'utf8');
  for (const name of ['', ' ', 'x'.repeat(121), 'bad\nname', 'First']) await assert.rejects(store.import(fromText(name)));
  await assert.rejects(store.import({ ...fromText('Oversized'), source: { kind: 'text', text: 'x'.repeat(1024 * 1024 + 1) } }));
  await assert.rejects(store.import({ ...fromText('Phrase limit'), passphrase: 'x'.repeat(65537) }));
  assert.equal(readFileSync(join(dir, 'ssh-keys.json'), 'utf8'), disk);
  const duplicate = await store.import(fromText('Different name'));
  assert.equal(first.fingerprint, duplicate.fingerprint); assert.notEqual(first.id, duplicate.id);
});

test('rejects non-regular, oversized and invalid-UTF8 source files', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec());
  const oversized = join(dir, 'too-large.key'); writeFileSync(oversized, ''); truncateSync(oversized, 1024 * 1024 + 1);
  const invalidUTF8 = join(dir, 'binary.key'); writeFileSync(invalidUTF8, Buffer.from([0xff, 0xfe, 0x80]));
  for (const path of [dir, oversized, invalidUTF8]) await assert.rejects(store.import({ name: 'Bad source', source: { kind: 'file', path } }));
  assert.deepEqual(store.list(), []);
});

test('rename keeps identity and material and remove rejects missing keys', async t => {
  const store = new SSHKeyStore(directory(t), secretCodec());
  const saved = await store.import(fromText('Before')); await store.import(fromText('Other'));
  await assert.rejects(store.rename(saved.id, 'Other')); await assert.rejects(store.rename('missing', 'No'));
  const renamed = await store.rename(saved.id, ' After ');
  assert.equal(renamed.id, saved.id); assert.equal(renamed.name, 'After'); assert.equal(renamed.fingerprint, saved.fingerprint);
  assert.equal((await store.resolve(saved.id)).privateKey === plain, true);
  await store.remove(saved.id); assert.equal(store.get(saved.id), undefined);
  await assert.rejects(store.resolve(saved.id)); await assert.rejects(store.remove(saved.id));
});

test('serializes writes and runs reference guard at actual deletion commit without an await gap', async t => {
  const dir = directory(t), base = secretCodec(); let entered!: () => void, release!: () => void;
  const blocked = new Promise<void>(resolve => { entered = resolve; }); const gate = new Promise<void>(resolve => { release = resolve; });
  let delayEncryption = false;
  const store = new SSHKeyStore(dir, { decrypt: base.decrypt, encrypt: async text => { if (delayEncryption) { entered(); await gate; } return base.encrypt(text); } });
  const first = await store.import(fromText('Protected')); delayEncryption = true;
  const adding = store.import(fromText('Queued')); await blocked;
  let referenced = false, guardCalls = 0;
  const removing = store.remove(first.id, () => { guardCalls++; if (referenced) throw new Error('Key is referenced'); });
  referenced = true; release(); await adding;
  await assert.rejects(removing, /referenced/); assert.equal(guardCalls, 1); assert.ok(store.get(first.id));
  referenced = false;
  await store.remove(first.id, () => { queueMicrotask(() => { assert.equal(store.get(first.id), undefined, 'removal commits before another microtask can create a reference'); }); });
  assert.deepEqual(store.list().map(key => key.name), ['Queued']);
});

test('crypto, write and guard failures preserve previous disk and metadata without revealing secrets', async t => {
  const dir = directory(t), base = secretCodec(); let broken = false;
  const store = new SSHKeyStore(dir, { decrypt: base.decrypt, encrypt: async text => { if (broken) throw new Error(text); return base.encrypt(text); } });
  const saved = await store.import(fromText('Keep')); const file = join(dir, 'ssh-keys.json'), previous = readFileSync(file, 'utf8');
  broken = true; await assert.rejects(store.import(fromText('Crypto failure')), error => { assert.equal(String(error).includes('-----BEGIN'), false); return true; }); broken = false;
  await assert.rejects(store.remove(saved.id, () => { throw new Error('Referenced'); }));
  renameSync(dir, `${dir}-held`); writeFileSync(dir, 'block destination');
  try { await assert.rejects(store.rename(saved.id, 'Write failure')); assert.equal(store.get(saved.id)?.name, 'Keep'); }
  finally { rmSync(dir); renameSync(`${dir}-held`, dir); }
  assert.equal(readFileSync(file, 'utf8'), previous); assert.equal((await store.resolve(saved.id)).privateKey === plain, true);
});

test('unavailable decryption preserves metadata and ciphertext but blocks resolve and export', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec()); const saved = await store.import(fromText());
  const file = join(dir, 'ssh-keys.json'), previous = readFileSync(file, 'utf8');
  const restored = new SSHKeyStore(dir, { encrypt: async () => { throw new Error('unavailable'); }, decrypt: async () => { throw new Error('private-material:leak'); } });
  await restored.initialize(); assert.equal(restored.list().length, 1);
  await assert.rejects(restored.resolve(saved.id), error => { assert.equal(String(error).includes('private-material:leak'), false); return true; });
  await assert.rejects(restored.export(saved.id, join(dir, 'unavailable.key')));
  assert.equal(readFileSync(file, 'utf8'), previous);
});

test('rejects a ciphertext payload swapped between identities or mismatched public metadata', async t => {
  const dir = directory(t), crypto = secretCodec(), store = new SSHKeyStore(dir, crypto);
  const first = await store.import(fromText('First')), second = await store.import(fromText('Second', ec));
  const file = join(dir, 'ssh-keys.json'), persisted = JSON.parse(readFileSync(file, 'utf8'));
  persisted.keys[0].ciphertext = persisted.keys[1].ciphertext; writeFileSync(file, JSON.stringify(persisted));
  const swapped = new SSHKeyStore(dir, crypto); await swapped.initialize(); await assert.rejects(swapped.resolve(first.id));
  persisted.keys[0] = { ...persisted.keys[1], id: first.id, name: 'First' }; writeFileSync(file, JSON.stringify(persisted));
  const mismatched = new SSHKeyStore(dir, crypto); await mismatched.initialize(); await assert.rejects(mismatched.resolve(first.id));
  assert.equal((await mismatched.resolve(second.id)).privateKey === ec, true);
});

test('never exports over the vault, including directory aliases, and failed exports preserve old targets', async t => {
  const dir = directory(t), store = new SSHKeyStore(dir, secretCodec()), saved = await store.import(fromText());
  const file = join(dir, 'ssh-keys.json'), previous = readFileSync(file, 'utf8');
  await assert.rejects(store.export(saved.id, file));
  const alias = `${dir}-alias`; symlinkSync(dir, alias, 'dir'); t.after(() => rmSync(alias, { force: true }));
  await assert.rejects(store.export(saved.id, join(alias, 'ssh-keys.json')));
  const target = join(dir, 'target-directory'); mkdirSync(target);
  await assert.rejects(store.export(saved.id, target));
  assert.equal(readFileSync(file, 'utf8'), previous);
});

test('rechecks the export destination after asynchronous decryption before committing private bytes', async t => {
  const dir = directory(t), base = secretCodec(); let blocked = false, entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  const store = new SSHKeyStore(dir, { encrypt: base.encrypt, decrypt: async bytes => { if (blocked) { entered(); await gate; } return base.decrypt(bytes); } });
  const saved = await store.import(fromText()), file = join(dir, 'ssh-keys.json'), previous = readFileSync(file, 'utf8');
  const other = join(dir, 'other'); mkdirSync(other);
  const alias = `${dir}-changing-alias`; symlinkSync(other, alias, 'dir'); t.after(() => rmSync(alias, { force: true }));
  blocked = true; const exporting = store.export(saved.id, join(alias, 'ssh-keys.json')); await started;
  rmSync(alias); symlinkSync(dir, alias, 'dir'); release();
  await assert.rejects(exporting);
  assert.equal(readFileSync(file, 'utf8'), previous, 'the encrypted vault cannot become a plaintext export target during keychain work');
});

test('bounds persisted vault size and key count before decrypting anything', async t => {
  const dir = directory(t), crypto = secretCodec(), store = new SSHKeyStore(dir, crypto);
  await store.import(fromText()); const file = join(dir, 'ssh-keys.json'), persisted = JSON.parse(readFileSync(file, 'utf8'));
  persisted.keys = Array.from({ length: 501 }, (_, i) => ({ ...persisted.keys[0], id: `key-${i}`, name: `Key ${i}` }));
  writeFileSync(file, JSON.stringify(persisted));
  await assert.rejects(new SSHKeyStore(dir, crypto).initialize(), /超限|过大/);
  writeFileSync(file, ''); truncateSync(file, 64 * 1024 * 1024 + 1);
  await assert.rejects(new SSHKeyStore(dir, crypto).initialize(), /超限|过大/);
  assert.equal(crypto.calls.decrypt, 0);
});
