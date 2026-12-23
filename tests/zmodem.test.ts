import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createZrinit, ZRQINIT_HEADER, Sender } from 'zmodem2';
import { ZmodemChannel, transferName, type ZmodemFiles } from '../src/main/zmodem';
import { waitUntil } from '../scripts/test-utils';

function channel(overrides: Partial<ZmodemFiles> = {}) {
  const input = new PassThrough();
  const wire = new PassThrough();
  const text: Buffer[] = [];
  const replies: Buffer[] = [];
  wire.on('data', chunk => replies.push(chunk));
  const channel = new ZmodemChannel(input, wire, {
    upload: async () => [],
    download: async () => null,
    ...overrides
  }, 'session', bytes => text.push(bytes));
  return { input, channel, replies, text: () => Buffer.concat(text).toString() };
}

test('ordinary terminal output and invalid ZHEX checksums pass through unchanged', () => {
  const { input, channel: z, text, replies } = channel();
  const source = '中文 **\x18B0100000027ffff\r\n***B00000000000000\r\n*';
  for (const byte of Buffer.from(source)) input.write(Buffer.from([byte]));
  z.close();
  assert.equal(text(), source);
  assert.equal(replies.length, 0);
});

test('split ZRQINIT starts one download, keeps preceding text and isolates simultaneous channels', async t => {
  const a = channel(), b = channel();
  t.after(() => { a.channel.close(); b.channel.close(); });
  a.input.write('prompt: ');
  for (const byte of ZRQINIT_HEADER.encode()) a.input.write(Buffer.from([byte]));
  await waitUntil(() => a.replies.length === 1, 'ZMODEM response');
  assert.equal(a.text(), 'prompt: ');
  assert.equal(a.channel.intercept('text'), true);
  assert.equal(b.channel.intercept('text'), false);
  assert.equal(a.channel.intercept('\x03'), true);
  assert.equal(a.channel.intercept('text'), false);
  assert.match(a.text(), /取消/);
  assert.ok(a.replies.at(-1)!.includes(Buffer.alloc(5, 0x18)));
});

test('repeated ZRINIT cannot upload without a file selection and disconnection invalidates a late choice', async () => {
  let picks = 0;
  let resolve!: (paths: string[]) => void;
  const pending = new Promise<string[]>(done => { resolve = done; });
  const { channel: z, input, replies } = channel({ upload: async () => { picks++; return pending; } });
  const handshake = createZrinit().encode();
  input.write(handshake);
  input.write(handshake);
  assert.equal(picks, 1);
  z.close();
  resolve(['missing']);
  await new Promise(done => setImmediate(done));
  assert.deepEqual(replies, []);
});

test('corrupt binary payload is never committed and a partial destination is discarded', async t => {
  const stream = new PassThrough();
  let committed = false, discarded = false;
  const { channel: z, input, replies, text } = channel({
    download: async () => ({
      stream, commit: async () => { committed = true; }, discard: async () => { discarded = true; }
    })
  });
  t.after(() => z.close());
  const sender = new Sender();
  sender.startFile('binary.jar', 128);
  input.write(sender.drainOutgoing());
  await waitUntil(() => replies.length > 0, 'receiver capabilities');
  sender.feedIncoming(replies.shift()!);
  input.write(sender.drainOutgoing());
  await waitUntil(() => replies.length > 0, 'download accepted');
  sender.feedIncoming(replies.shift()!);
  sender.feedFile(Buffer.alloc(128, 0xab));
  const packet = sender.drainOutgoing();
  packet[50] ^= 1;
  input.write(packet);
  await waitUntil(() => discarded, 'discard after CRC failure');
  assert.equal(committed, false);
  assert.equal(stream.destroyed, true);
  assert.doesNotMatch(text(), /下载完成/);
  assert.equal(z.intercept('echo'), false);
});

test('remote file names are single safe display names', () => {
  assert.equal(transferName('/var/lib/../name.jar'), 'name.jar');
  assert.equal(transferName('C:\\tmp\\..\\文件 1.jar'), '文件 1.jar');
  assert.equal(transferName('..'), 'download.bin');
  assert.equal(transferName('evil\x1b[2J\n.txt'), 'evil_[2J_.txt');
});

test('cancelled rz drains late ZRPOS and split CAN runs while preserving the next shell prompt', async t => {
  const { channel: z, input, text } = channel();
  t.after(() => z.close());
  input.write(createZrinit().encode());
  await waitUntil(() => text().includes('传输已取消'), 'cancelled upload');
  const cancel = '\x18'.repeat(10) + '\b'.repeat(10);
  const trailer = '**\x18B0900000000a87c\r\x8a\x11' + cancel + '\r\nlrz: file removed.\r\n' + cancel + 'shell$ ';
  for (const byte of Buffer.from(trailer, 'latin1')) input.write(Buffer.from([byte]));
  await waitUntil(() => text().endsWith('shell$ '), 'return to prompt');
  assert.match(text(), /lrz: file removed/);
  assert.doesNotMatch(text(), /[\x18\x08�]|B0900/);
});
