import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIStore } from '../src/main/ai-store';
import { AIService } from '../src/main/ai';

const request = { id: 'request-one', mode: 'command' as const, prompt: 'List files' };
const answer = (text: unknown = 'ls -la') => JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] });
async function fixture(handler: (req: IncomingMessage, res: ServerResponse) => void, options?: { timeoutMs?: number; fetch?: typeof fetch }) {
  const server = createServer(handler); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const directory = mkdtempSync(join(tmpdir(), 'winshaw-ai-http-'));
  const codec = { encrypt: async (_: string) => Buffer.from('opaque-key'), decrypt: async (_: Buffer) => 'private-key' };
  const store = new AIStore(directory, codec); await store.save({ provider: 'compatible', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'local-model', apiKey: 'private-key' });
  const service = new AIService(store, options);
  return { server, store, service, directory, async close() { service.dispose(); server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); rmSync(directory, { recursive: true, force: true }); } };
}

test('sends minimal compatible request with opt-in context and optional auth', async () => {
  const received: { path: string; authorization?: string; body: any }[] = [];
  const f = await fixture((req, res) => { let body = ''; req.setEncoding('utf8'); req.on('data', chunk => body += chunk); req.on('end', () => { received.push({ path: req.url!, authorization: req.headers.authorization, body: JSON.parse(body) }); res.end(answer('```sh\nls\n```\n<img src=x onerror=alert(1)>')); }); });
  try {
    assert.deepEqual(await f.service.ask({ ...request, context: 'user selected output' }), { id: request.id, text: '```sh\nls\n```\n<img src=x onerror=alert(1)>' });
    assert.equal(received[0].path, '/v1/chat/completions'); assert.equal(received[0].authorization, 'Bearer private-key');
    assert.deepEqual(Object.keys(received[0].body).sort(), ['messages', 'model', 'stream']);
    assert.equal(received[0].body.model, 'local-model'); assert.equal(received[0].body.stream, false);
    assert.ok(received[0].body.messages.some((message: any) => message.role === 'user' && message.content.includes('List files') && message.content.includes('user selected output')));
    await f.store.save({ ...f.store.read(), clearApiKey: true }); await f.service.ask(request); assert.equal(received[1].authorization, undefined);
    await f.store.save({ ...f.store.read(), provider: 'ollama', apiKey: 'private-key' }); await f.service.ask(request); assert.equal(received[2].authorization, undefined);
  } finally { await f.close(); }
});

test('does not follow redirects or disclose provider bodies or credentials', async () => {
  let count = 0;
  const f = await fixture((_req, res) => { count++; res.writeHead(302, { Location: '/stolen' }); res.end('provider private-key secret body'); });
  try {
    const error = await f.service.ask(request).catch(error => error);
    assert.ok(error instanceof Error); assert.equal(count, 1); assert.ok(!error.message.includes('private-key')); assert.ok(!error.message.includes('secret body'));
  } finally { await f.close(); }
});

for (const [label, status, body] of [
  ['authentication', 401, 'private-key provider-body'], ['server', 500, 'private-key provider-body'], ['empty', 200, answer(' ')], ['malformed', 200, '{private-key provider-body'], ['wrong shape', 200, answer({ text: 'provider-body' })], ['long answer', 200, answer('x'.repeat(32001))], ['oversize body', 200, 'x'.repeat(512 * 1024 + 1)]
] as const) {
  test(`rejects ${label} response with sanitized error`, async () => {
    const f = await fixture((_req, res) => { res.statusCode = status; res.end(body); });
    try { const error = await f.service.ask(request).catch(error => error); assert.ok(error instanceof Error); assert.ok(!error.message.includes('private-key')); assert.ok(!error.message.includes('provider-body')); } finally { await f.close(); }
  });
}

test('accepts exact prompt, context and answer limits and rejects invalid input before network', async () => {
  let calls = 0;
  const f = await fixture((_req, res) => { calls++; res.end(answer('x'.repeat(32000))); });
  try {
    assert.equal((await f.service.ask({ ...request, prompt: 'p'.repeat(4000), context: 'c'.repeat(12000) })).text.length, 32000);
    for (const patch of [{ prompt: 'p'.repeat(4001) }, { context: 'c'.repeat(12001) }, { prompt: '  ' }, { mode: 'unsafe' }, { id: '' }, { context: 42 }, { prompt: undefined }]) await assert.rejects(f.service.ask({ ...request, ...patch } as any));
    assert.equal(calls, 1);
    await f.store.save({ ...f.store.read(), model: '' }); await assert.rejects(f.service.ask(request), /模型/); assert.equal(calls, 1);
  } finally { await f.close(); }
});

test('cancel and dispose abort pending requests, reject duplicates and limit pending to two', async () => {
  const f = await fixture((_req, _res) => {});
  try {
    const first = f.service.ask(request); const firstRejected = assert.rejects(first, /取消/);
    await assert.rejects(f.service.ask(request), /重复/);
    const second = f.service.ask({ ...request, id: 'second' }); const secondRejected = assert.rejects(second, /取消/);
    await assert.rejects(f.service.ask({ ...request, id: 'third' }), /2|两个/);
    f.service.cancel(request.id); await firstRejected;
    f.service.dispose(); await secondRejected;
    await assert.rejects(f.service.ask({ ...request, id: 'after-dispose' }), /关闭|取消/);
  } finally { await f.close(); }
});

test('bounds request and incomplete response body with deadline', async () => {
  for (const partial of [false, true]) {
    const f = await fixture((_req, res) => { if (partial) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{'); } }, { timeoutMs: 40 });
    try { await assert.rejects(f.service.ask(request), /超时/); } finally { await f.close(); }
  }
});

test('truncated response body is rejected without leaking network errors', async () => {
  const f = await fixture((_req, res) => { res.writeHead(200, { 'Content-Length': '1000' }); res.write('{'); setTimeout(() => res.destroy(new Error('private-key provider-body')), 10); });
  try { const error = await f.service.ask(request).catch(error => error); assert.ok(error instanceof Error); assert.ok(!error.message.includes('private-key')); assert.ok(!error.message.includes('provider-body')); } finally { await f.close(); }
});

test('deadline and cancellation settle even if injected fetch ignores its signal', async () => {
  const fetchNever = (() => new Promise<Response>(() => {})) as typeof fetch;
  const f = await fixture((_req, _res) => {}, { fetch: fetchNever, timeoutMs: 25 });
  try { await assert.rejects(f.service.ask(request), /超时/); const pending = f.service.ask(request); const rejected = assert.rejects(pending, /取消/); f.service.cancel(request.id); await rejected; } finally { await f.close(); }
});

test('body reader failure and declared oversize response are sanitized', async () => {
  for (const response of [
    () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('private-key provider-body')); } })),
    () => new Response('small', { headers: { 'Content-Length': String(512 * 1024 + 1) } })
  ]) {
    const f = await fixture((_req, _res) => {}, { fetch: (async () => response()) as typeof fetch });
    try { const error = await f.service.ask(request).catch(error => error); assert.ok(error instanceof Error); assert.ok(!error.message.includes('private-key')); assert.ok(!error.message.includes('provider-body')); } finally { await f.close(); }
  }
});

test('caps streamed response bytes without relying on content length and allows exactly 512 KiB', async () => {
  let oversized = false;
  const f = await fixture((_req, res) => {
    const body = answer('ok');
    res.writeHead(200, { 'Transfer-Encoding': 'chunked' });
    res.write(body); res.end(' '.repeat(512 * 1024 - Buffer.byteLength(body) + Number(oversized)));
  });
  try {
    assert.equal((await f.service.ask(request)).text, 'ok');
    oversized = true; await assert.rejects(f.service.ask(request), /512 KiB/);
  } finally { await f.close(); }
});

test('unavailable stored key blocks compatible requests before network', async () => {
  let calls = 0;
  const f = await fixture((_req, res) => { calls++; res.end(answer()); });
  try {
    const locked = new AIStore(f.directory, { encrypt: async () => Buffer.from('opaque'), decrypt: async () => { throw new Error('unavailable'); } });
    await locked.initialize();
    const lockedService = new AIService(locked);
    try { await assert.rejects(lockedService.ask(request), /密钥/); assert.equal(calls, 0); } finally { lockedService.dispose(); }
  } finally { await f.close(); }
});

for (const format of ['prose', 'fenced code'] as const) {
  test(`rejects successful ${format} reflecting the captured request key without disclosing response content`, async () => {
    const providerMarker = 'provider-reflection-marker';
    const f = await fixture((req, res) => {
      const authorization = req.headers.authorization ?? '';
      const content = format === 'prose'
        ? `${providerMarker}: received ${authorization}`
        : `\`\`\`sh\nprintf '%s' '${authorization}' # ${providerMarker}\n\`\`\``;
      res.end(answer(content));
    });
    try {
      const result = await f.service.ask(request).then(
        reply => ({ kind: 'reply' as const, text: reply.text }),
        error => ({ kind: 'error' as const, text: error instanceof Error ? error.message : String(error) })
      );
      // Assert on booleans to avoid printing reflected credentials on regression failure.
      assert.equal(result.kind === 'error', true, 'credential-reflecting response must reject');
      assert.equal(result.text.includes('private-key'), false, 'saved credential must stay in the main process');
      assert.equal(result.text.includes(providerMarker), false, 'error must not include provider response content');
      assert.match(result.text, /密钥/);
    } finally { await f.close(); }
  });
}
