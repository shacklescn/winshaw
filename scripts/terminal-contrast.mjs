import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

// Removing contrast adjustment must fail on the real rendered blue-on-green directory name.
const samples = [
  { name: 'ow_777', sgr: '34;42', background: [107, 219, 128] },
  { name: 'tmp_sticky', sgr: '30;42', background: [107, 219, 128], foreground: [29, 37, 40] },
  { name: 'indexed_dir', sgr: '38;5;33;48;5;34', background: [0, 175, 0] },
  { name: 'truecolor_dir', sgr: '38;2;48;95;72;48;2;48;100;72', background: [48, 100, 72] },
  { name: 'regular_dir', sgr: '34', background: [40, 48, 51], foreground: [80, 169, 237] },
  { name: 'plain_text', sgr: '0', background: [40, 48, 51], foreground: [227, 229, 229] },
];

function luminance(rgb) {
  const [r, g, b] = rgb.map(value => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(foreground, background) {
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const require = createRequire(import.meta.url);
const server = await startTestServer();
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-contrast-'));
const artifacts = path.resolve('artifacts');
await mkdir(artifacts, { recursive: true });
let app;
try {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || require('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000,
  });
  const logPath = path.join(profile, 'terminal.log');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, logPath);
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('会话名称', { exact: true }).fill('目录颜色验收');
  await form.getByLabel('主机地址', { exact: true }).fill(server.host);
  await form.getByLabel('端口', { exact: true }).fill(String(server.port));
  await form.getByLabel('用户名', { exact: true }).fill(server.username);
  await form.locator('input[type="password"]').fill(server.password);
  await form.getByRole('button', { name: '保存并连接' }).click();
  await waitUntil(async () => {
    const connections = await page.evaluate(async () => (await window.winshaw.bootstrap()).connections);
    const failed = connections.find(c => c.status === 'failed');
    if (failed) throw new Error(`Contrast SSH fixture failed: ${failed.error}`);
    return connections.some(c => c.status === 'ready');
  }, 'contrast SSH connection', 35000);
  const id = await page.evaluate(async () =>
    (await window.winshaw.bootstrap()).connections.find(c => c.status === 'ready').id);
  // The fixture echoes literal SGR data through SSH; it does not run chmod or touch a user server.
  const output = samples.map(sample => `\x1b[${sample.sgr}m${sample.name}\x1b[0m`).join('  ');
  await page.evaluate(({ id, output }) => window.winshaw.terminalWrite(id, `echo ${output}\r`), { id, output });
  await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows span')]
    .some(span => span.textContent.includes('plain_text')), undefined, { polling: 100, timeout: 15000 });

  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme,
      theme, { polling: 100, timeout: 15000 });
    const rendered = await page.evaluate(names => names.map(name => {
      const span = [...document.querySelectorAll('.xterm-rows span')]
        .find(node => node.textContent.includes(name));
      const channels = css => css.match(/[\d.]+/g).map(Number);
      const foreground = channels(getComputedStyle(span).color);
      let background;
      for (let node = span; node; node = node.parentElement) {
        const color = channels(getComputedStyle(node).backgroundColor);
        if (color.length === 3 || color[3] === 1) { background = color.slice(0, 3); break; }
        if (color[3] !== 0) throw new Error('Contrast fixture needs an opaque background');
      }
      return { name, foreground: foreground.slice(0, 3), background };
    }), samples.map(sample => sample.name));
    await page.screenshot({ path: path.join(artifacts, `winshaw-terminal-contrast-${theme}.png`) });
    for (const sample of samples) {
      const cell = rendered.find(item => item.name === sample.name);
      assert.deepEqual(cell.background, sample.background, `${sample.name}: server background preserved`);
      const ratio = contrast(cell.foreground, cell.background);
      console.log(`${theme} ${sample.name}: ${ratio.toFixed(3)}:1 (${cell.foreground.join(',')})`);
      assert.ok(ratio >= 4.5, `${sample.name}: rendered contrast ${ratio.toFixed(3)}:1 must be at least 4.5:1`);
      if (sample.foreground) assert.deepEqual(cell.foreground, sample.foreground, `${sample.name}: readable foreground preserved`);
    }
  }
  await page.evaluate(id => window.winshaw.exportLog(id), id);
  const log = await readFile(logPath, 'utf8');
  for (const sample of samples) assert.ok(log.includes(`\x1b[${sample.sgr}m${sample.name}\x1b[0m`), 'original ANSI output preserved in log');
  assert.deepEqual(errors, [], 'no renderer errors');
  console.log('PASS: ANSI / indexed / RGB directory contrast, unchanged backgrounds and readable colors, SGR reset, both themes, original SSH log');
} catch (error) {
  if (app) {
    const page = await app.firstWindow().catch(() => undefined);
    if (page) {
      await page.screenshot({ path: path.join(artifacts, 'winshaw-terminal-contrast-failure.png') }).catch(() => {});
      console.error(await page.locator('body').innerText().catch(() => 'Renderer unavailable'));
    }
  }
  throw error;
} finally {
  if (app) {
    const child = app.process();
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      const exited = new Promise(resolve => {
        child.once('exit', resolve);
        timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
      });
      try {
        await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]);
        await exited;
      } finally { clearTimeout(timer); }
    }
  }
  await server.close();
  await rm(profile, { recursive: true, force: true });
}
