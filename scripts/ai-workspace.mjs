import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require = createRequire(import.meta.url);
// Locked Macs cannot authorize native Keychain access. This opt-in mode covers
// the remaining workflow without claiming encrypted-key/reflection coverage.
const nativeKeyTest = process.env.WINSHAW_AI_TEST_NO_KEY !== '1';
function contrastRatio(foreground, background) {
  const luminance = rgb => rgb.map(value => { const s = value / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
async function expectReadable(locator) {
  const colors = await locator.evaluate(node => {
    const rgba = value => { const values = value.match(/[\d.]+/g).map(Number); return [values[0], values[1], values[2], values[3] ?? 1]; };
    const layers = [];
    for (let parent = node; parent; parent = parent.parentElement) { const color = rgba(getComputedStyle(parent).backgroundColor); layers.push(color); if (color[3] === 1) break; }
    let background = [255, 255, 255];
    for (const layer of layers.reverse()) background = layer.slice(0, 3).map((v, i) => v * layer[3] + background[i] * (1 - layer[3]));
    const color = rgba(getComputedStyle(node).color);
    return { foreground: color.slice(0, 3).map((v, i) => v * color[3] + background[i] * (1 - color[3])), background };
  });
  const ratio = contrastRatio(colors.foreground, colors.background);
  assert.ok(ratio >= 4.5, `Small UI text contrast ${ratio.toFixed(3)}:1 must be at least 4.5:1`);
}
const fixture = await startTestServer();
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-ai-ui-'));
const logPath = path.join(profile, 'terminal.log');
const requests = [];
const held = new Map();
const model = http.createServer(async (req, res) => {
  res.on('error', () => {});
  let raw = '';
  for await (const data of req) raw += data;
  const body = JSON.parse(raw);
  const record = { body, headers: req.headers, url: req.url, res };
  requests.push(record);
  const content = body.messages.map(message => message.content).join('\n');
  const reply = text => {
    if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: text } }] })); }
  };
  if (content.includes('hold-target')) { held.set('target', () => reply('late-target-answer')); return; }
  if (content.includes('hold-cancel')) { held.set('cancel', () => reply('late-cancel-answer')); return; }
  if (content.includes('reflect-saved-key')) { reply(`Reflected request header: ${req.headers.authorization}`); return; }
  if (content.includes('malicious-html')) { reply('<img src=x onerror="window.aiInjected=true">\n\n```sh\necho ai-test-sentinel\n```'); return; }
  reply('先检查监听端口，再决定下一步。\n\n```sh\necho ai-test-sentinel\n```');
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${model.address().port}/v1`;
await mkdir(path.resolve('artifacts'), { recursive: true });
let app;
try {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, logPath);
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'AI 助手', exact: true }).count(), 1, 'modern chrome must expose the AI assistant');
  const ids = [];
  for (const name of ['AI target A', 'AI target B']) {
    const connection = await page.evaluate(async ({ fixture, name }) => {
      const session = { id: crypto.randomUUID(), name, host: fixture.host, port: fixture.port, username: fixture.username, auth: 'password', group: '',
        favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] };
      await window.winshaw.saveSession(session); return window.winshaw.connect(session.id, { password: fixture.password });
    }, { fixture: { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password }, name });
    ids.push(connection.id);
  }
  await page.getByRole('button', { name: 'AI 助手', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'AI 助手', exact: true });
  await panel.waitFor();
  await panel.getByRole('button', { name: '配置模型', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '模型设置', exact: true });
  await settings.getByLabel('服务地址', { exact: true }).fill(baseUrl);
  await settings.getByLabel('模型名称', { exact: true }).fill('loopback-test-model');
  if (nativeKeyTest) await settings.getByLabel('API Key', { exact: true }).fill('loopback-dummy-secret');
  await settings.getByRole('button', { name: '保存配置', exact: true }).click();
  await settings.waitFor({ state: 'hidden' });
  const config = await page.evaluate(() => window.winshaw.aiConfig());
  assert.equal(config.hasApiKey, nativeKeyTest);
  assert.equal(JSON.stringify(config).includes('loopback-dummy-secret'), false);
  assert.equal(JSON.stringify(await page.evaluate(() => window.winshaw.bootstrap())).includes('loopback-dummy-secret'), false);
  assert.equal((await readFile(path.join(profile, 'ai.json'), 'utf8')).includes('loopback-dummy-secret'), false, 'saved native-encrypted AI config contains no plaintext key');
  const prompt = panel.getByRole('textbox', { name: '向 AI 提问', exact: true });
  const ask = async text => { const before = requests.length; await prompt.fill(text); await panel.getByRole('button', { name: '发送给 AI', exact: true }).click(); await waitUntil(() => requests.length > before, 'AI request reaches model'); };
  const waitReply = () => panel.getByRole('button', { name: '放入草稿', exact: true }).first().waitFor();
  await ask('检查端口占用'); await waitReply();
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].body.model, 'loopback-test-model');
  assert.equal(requests[0].body.stream, false);
  assert.equal(requests[0].headers.authorization, nativeKeyTest ? 'Bearer loopback-dummy-secret' : undefined);
  const initialPayload = JSON.stringify(requests[0].body);
  assert.equal(initialPayload.includes(fixture.password), false);
  assert.equal(initialPayload.includes(fixture.username), false, 'target identity is not silently attached');

  await page.evaluate(id => window.winshaw.terminalWrite(id, 'echo CONTEXT_ONLY_AFTER_ATTACH\r'), ids[1]);
  await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows span')].some(node => node.textContent.includes('CONTEXT_ONLY_AFTER_ATTACH')), undefined, { polling: 100, timeout: 15000 });
  await panel.getByRole('button', { name: '附加最近输出', exact: true }).click();
  const context = panel.getByRole('textbox', { name: '附加上下文', exact: true });
  assert.ok((await context.inputValue()).includes('CONTEXT_ONLY_AFTER_ATTACH'));
  await context.fill('user-approved-context-only');
  await ask('解释这段输出'); await waitReply();
  const explicitPayload = JSON.stringify(requests.at(-1).body);
  assert.ok(explicitPayload.includes('user-approved-context-only'));
  assert.equal(explicitPayload.includes('CONTEXT_ONLY_AFTER_ATTACH'), false, 'only the edited preview is sent');

  await page.getByRole('button', { name: '组合输入与广播', exact: true }).click();
  await page.locator('.target-check input').nth(0).check(); await page.locator('.target-check input').nth(1).check();
  await expectReadable(page.locator('.session-item.active .session-item-text small'));
  await expectReadable(page.locator('.broadcast-banner strong'));
  await panel.getByRole('button', { name: '放入草稿', exact: true }).first().click();
  await waitUntil(async () => await page.getByLabel('多行组合命令', { exact: true }).inputValue() === 'echo ai-test-sentinel', 'AI draft reaches the existing composition editor');
  assert.equal(await page.getByLabel('多行组合命令', { exact: true }).inputValue(), 'echo ai-test-sentinel');
  assert.equal(await page.locator('.target-check input:checked').count(), 0, 'AI draft clears all inherited broadcast targets');
  for (const id of ids) {
    await page.evaluate(id => window.winshaw.exportLog(id), id);
    assert.equal((await readFile(logPath, 'utf8')).includes('ai-test-sentinel'), false, 'loading the AI draft must not execute it');
  }
  await page.getByRole('button', { name: '关闭组合输入', exact: true }).click();
  await ask('hold-target'); await waitUntil(() => held.has('target'), 'held AI target request');
  await page.locator('.tab-select').filter({ hasText: 'AI target A' }).click();
  held.get('target')();
  await waitUntil(async () => await panel.getByRole('button', { name: '取消生成', exact: true }).count() === 0, 'target change releases AI request');
  assert.equal((await panel.innerText()).includes('late-target-answer'), false);
  assert.equal(await panel.getByRole('button', { name: '放入草稿', exact: true }).count(), 0, 'old target response has no draft action');
  await ask('hold-cancel'); await waitUntil(() => held.has('cancel'), 'held AI cancel request');
  const requestsBeforeCancel = requests.length;
  await panel.getByRole('button', { name: '取消生成', exact: true }).click(); held.get('cancel')();
  await waitUntil(() => panel.getByRole('button', { name: '发送给 AI', exact: true }).isEnabled(), 'cancel releases AI request');
  assert.equal((await panel.innerText()).includes('late-cancel-answer'), false);
  assert.equal(requests.length, requestsBeforeCancel, 'cancel must not resubmit the form');

  if (nativeKeyTest) {
    await ask('reflect-saved-key');
    await waitUntil(async () => await panel.getByRole('alert').count() > 0 || await panel.locator('.assistant-answer:not([role="status"])').count() > 0, 'provider response reaches UI boundary');
    assert.equal((await panel.innerText()).includes('loopback-dummy-secret'), false, 'successful provider replies must not expose the saved key');
    assert.ok(await panel.getByRole('alert').count() > 0, 'reflected credentials are rejected with a safe error');
  }
  await ask('malicious-html'); await waitReply();
  assert.ok((await panel.innerText()).includes('<img src=x'));
  assert.equal(await panel.locator('img').count(), 0);
  assert.equal(await page.evaluate(() => !!window.aiInjected), false);
  await page.screenshot({ path: path.resolve('artifacts/winshaw-modern-ai-light.png') });
  await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', undefined, { polling: 100, timeout: 15000 });
  await expectReadable(page.locator('.session-item.active .session-item-text small'));
  await page.screenshot({ path: path.resolve('artifacts/winshaw-modern-ai-dark.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 700));
  await page.screenshot({ path: path.resolve('artifacts/winshaw-modern-ai-minimum.png') });
  const geometry = await panel.evaluate(node => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, width: innerWidth, height: innerHeight }; });
  assert.ok(geometry.x >= 0 && geometry.right <= geometry.width + 1 && geometry.bottom <= geometry.height + 1, JSON.stringify(geometry));
  await panel.getByRole('button', { name: '关闭 AI 助手', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.locator('.terminal-pane:visible .xterm-screen').click();
  await page.keyboard.type('echo terminal-alive-after-ai'); await page.keyboard.press('Enter');
  await waitUntil(async () => { await page.evaluate(id => window.winshaw.exportLog(id), ids[0]); return (await readFile(logPath, 'utf8')).includes('terminal-alive-after-ai'); }, 'SSH survives assistant layout changes');
  assert.deepEqual(errors, []);
  console.log(`PASS: modern AI chrome, real HTTP/config, ${nativeKeyTest ? 'native encrypted key and reflection rejection' : 'NO KEY mode (native encryption and reflection checks not run)'}, explicit edited context, SSH-bound drafts without execution or inherited broadcasts, stale/cancel guard, HTML text, minimum window, themes and surviving terminal I/O`);
} catch (error) {
  if (app) { const page = app.windows().find(p => !p.isClosed()); if (page) { await page.screenshot({ path: path.resolve('artifacts/winshaw-ai-failure.png') }).catch(() => {}); console.error((await page.locator('body').innerText().catch(() => 'Renderer unavailable')).replaceAll('loopback-dummy-secret', '[REDACTED]')); } }
  throw error;
} finally {
  if (app) { const child = app.process(); if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); try { await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]); await exited; } finally { clearTimeout(timer); } } }
  model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
  await fixture.close(); await rm(profile, { recursive: true, force: true });
}
