import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { startReadlineServer } from '../tests/helpers/readline-server.ts';
import { waitUntil } from './test-utils.ts';

const fixture = await startReadlineServer({ prompt: 'wheel$ ' });
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-wheel-input-'));
let app;
try {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || createRequire(import.meta.url)('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' },
  });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  const connection = await page.evaluate(async endpoint => {
    const session = await window.winshaw.saveSession({
      id: crypto.randomUUID(), name: 'Wheel regression', group: '', host: endpoint.host, port: endpoint.port,
      username: endpoint.username, auth: 'password', favorite: false, color: '#6699ff', tags: [],
      keepalive: 30, remotePath: '/', tunnels: [],
    });
    return window.winshaw.connect(session.id, { password: endpoint.password });
  }, { host: fixture.host, port: fixture.port, username: fixture.username, password: fixture.password });
  const screen = page.locator('.terminal-pane:visible .xterm-screen');
  const rows = screen.locator('.xterm-rows > div');
  await screen.click();
  await waitUntil(async () => (await rows.allTextContents()).some(row => row.trimEnd() === 'wheel$'), 'interactive Bash prompt');
  const remoteInput = () => Buffer.concat(fixture.sessions[0].input).toString('latin1');
  const write = data => page.evaluate(({ id, data }) => window.winshaw.terminalWrite(id, data), { id: connection.id, data });
  const containsRow = async text => (await rows.allTextContents()).some(value => value.replaceAll('\u00a0', ' ').includes(text));
  // A key typed after a wheel event provides an ordered ACK on the same SSH channel.
  // No timeout-based absence assertions: all preceding input must have arrived first.
  const wheelInput = async (dy, ctrl = false, position) => {
    const offset = remoteInput().length;
    await screen.evaluate(() => {
      window.__wheelInputReceived = false;
      window.addEventListener('wheel', () => { window.__wheelInputReceived = true; }, { once: true, capture: true });
    });
    await screen.hover({ position });
    if (ctrl) await page.keyboard.down('Control');
    try {
      await page.mouse.wheel(0, dy);
      await page.waitForFunction(() => window.__wheelInputReceived);
    } finally {
      if (ctrl) await page.keyboard.up('Control');
    }
    await page.keyboard.type('~');
    await waitUntil(() => remoteInput().slice(offset).endsWith('~'), 'key following mouse wheel arrived at Bash');
    return remoteInput().slice(offset, -1);
  };
  const screenMode = async (sequences, label) => {
    await write('\x03');
    await write(`printf '${sequences}\\033[2J\\033[H%s\\r\\n' '${label}'; history -s 'echo WHEEL-HISTORY-ENTRY'\r`);
    await waitUntil(async () => (await rows.first().textContent()).trimEnd() === label && await containsRow('wheel$ '), label);
  };

  // Compare both xterm mouse-report encodings at the same position on the grid.
  // A column above 95 forces a high-bit byte in the classic six-byte encoding.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 800));
  await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: connection.sessionId, password: fixture.password });
  await page.locator('.connection-tab .tab-select').first().click();
  await page.getByRole('button', { name: '组合输入与广播', exact: true }).click();
  const targets = page.locator('.target-check input');
  await targets.nth(0).check();
  await targets.nth(1).check();
  await page.getByRole('button', { name: '组合输入与广播', exact: true }).click();
  await page.locator('.broadcast-banner').waitFor();
  await page.locator('.terminal-pane:visible .xterm-helper-textarea').focus();
  const otherInput = () => Buffer.concat(fixture.sessions[1].input).toString('latin1');
  await screenMode('\\033[?1000h\\033[?1006h', 'WHEEL-COORDS');
  const position = await screen.evaluate(node => ({ x: node.clientWidth - 25, y: 45 }));
  const otherOffset = otherInput().length;
  const sgr = await wheelInput(-180, false, position);
  const coords = /^\x1b\[<64;(\d+);(\d+)M$/.exec(sgr);
  assert.ok(coords, 'SGR reports the pointer coordinates');
  await waitUntil(() => otherInput().slice(otherOffset).endsWith('~'), 'typed key reaches the other broadcast target');
  assert.equal(otherInput().slice(otherOffset), '~', 'SGR wheel reports stay on the source connection during keyboard broadcasting');
  const col = Number(coords[1]), row = Number(coords[2]);
  assert.ok(col > 95 && col <= 223, 'the test position exercises a non-ASCII classic coordinate');
  await screenMode('\\033[?1006l', 'WHEEL-CLASSIC');
  const beforeClassic = otherInput().length;
  assert.equal(await wheelInput(180, false, position), '\x1b[M' + String.fromCharCode(97, col + 32, row + 32),
    'classic TUI receives the exact six bytes for wheel down');
  await waitUntil(() => otherInput().slice(beforeClassic).endsWith('~'), 'keyboard broadcast still active');
  assert.equal(otherInput().slice(beforeClassic), '~', 'classic wheel reports stay on the source connection');

  // Model a shell left on the alternate screen by a remote full-screen program.
  await screenMode('\\033[?1000l\\033[?1049h', 'WHEEL-ALT');
  await page.keyboard.type('current-draft');
  await waitUntil(() => remoteInput().endsWith('current-draft'), 'draft reached the SSH server');
  assert.equal(await wheelInput(-180), '', 'scrolling up on the alternate screen must not send a history key');
  assert.equal(await wheelInput(180), '', 'scrolling down on the alternate screen must not send a history key');
  await waitUntil(() => containsRow('wheel$ current-draft~~'), 'rolling the wheel preserves the unexecuted draft');
  await page.keyboard.press('ArrowUp');
  await waitUntil(() => containsRow('wheel$ echo WHEEL-HISTORY-ENTRY'), 'real Up key recalls history');
  await page.keyboard.press('ArrowDown');
  await waitUntil(() => containsRow('wheel$ current-draft~~'), 'real Down key restores the draft');

  await screenMode('\\033[?9h', 'WHEEL-X10');
  assert.equal(await wheelInput(-180), '', 'button-only X10 tracking must not synthesize a history key');
  await screenMode('\\033[?9l\\033[?1000h\\033[?1006h', 'WHEEL-SGR');
  assert.match(await wheelInput(-180), /^\x1b\[<64;\d+;\d+M$/, 'mouse-aware TUI receives wheel-up report');
  assert.match(await wheelInput(180), /^\x1b\[<65;\d+;\d+M$/, 'mouse-aware TUI receives wheel-down report');
  const font = () => page.evaluate(async () => (await window.winshaw.bootstrap()).state.settings.fontSize);
  const previousSize = await font();
  assert.equal(await wheelInput(-180, true), '', 'Control+wheel keeps zoom local even with remote mouse reporting');
  await waitUntil(async () => await font() === previousSize + 1, 'Control+wheel still increases the terminal font');

  await screenMode('\\033[?1006l\\033[?1000l', 'WHEEL-COMPAT');
  const setCompatibility = async value => {
    await page.evaluate(async value => {
      await window.winshaw.saveSettings({ terminalWheelSendsArrows: value });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, value);
  };
  await setCompatibility(true);
  const beforeCompat = otherInput().length;
  assert.equal(await wheelInput(-180), '\x1b[A', 'opt-in mode sends Up to the active alternate-screen pane');
  assert.equal(await wheelInput(180), '\x1b[B', 'opt-in mode sends Down to the active alternate-screen pane');
  await waitUntil(() => otherInput().slice(beforeCompat).split('~').length >= 3,
    'both keyboard markers reached the other terminal');
  assert.equal(otherInput().slice(beforeCompat), '~~', 'compatibility wheel keys stay in their source terminal');
  await page.getByRole('button', { name: '停用', exact: true }).click();
  await page.locator('.terminal-pane:visible .xterm-helper-textarea').focus();
  await setCompatibility(false);
  assert.equal(await wheelInput(-180), '', 'turning off compatibility takes effect in the existing session');

  await screenMode('\\033[?1049l', 'WHEEL-MAIN');
  await write('printf "line-%03d\\n" {1..160}\r');
  await waitUntil(() => containsRow('line-160'), 'normal screen has scrollback');
  const firstLine = await rows.first().textContent();
  const offset = remoteInput().length;
  await screen.hover();
  await page.mouse.wheel(0, -640);
  await waitUntil(async () => (await rows.first().textContent()) !== firstLine, 'ordinary wheel scrolls back through output');
  await page.mouse.wheel(0, 3200);
  await waitUntil(() => containsRow('line-160'), 'ordinary wheel scrolls forward to current output');
  await page.mouse.wheel(0, -640);
  const bottom = page.locator('.terminal-pane:visible').getByRole('button', { name: '回到底部' });
  await bottom.click();
  await waitUntil(() => containsRow('line-160'), 'back-to-bottom restores current output');
  await bottom.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.terminal-pane:visible .xterm-helper-textarea').evaluate(node => node === document.activeElement),
    true, 'back-to-bottom returns keyboard focus to the terminal');
  await page.keyboard.type('~');
  await waitUntil(() => remoteInput().slice(offset).endsWith('~'), 'normal scroll finished');
  assert.equal(remoteInput().slice(offset), '~', 'ordinary scrolling sends no remote input');
  await screen.hover();
  await page.mouse.wheel(0, -640);
  await bottom.waitFor();
  await app.evaluate(({ BrowserWindow }, connectionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('winshaw:event', { type: 'terminal', connectionId, data: '\x1b[3J' });
  }, connection.id);
  await bottom.waitFor({ state: 'hidden' });

  // Exercise a real mouse-aware editor in the fixture's disposable home directory.
  await write('\x03');
  await write("printf 'vim-row-%03d\\n' {1..180} > wheel-vim.txt && /usr/bin/vim -Nu NONE -i NONE -n -c 'set mouse=a' wheel-vim.txt\r");
  const firstVimRow = async () => /^vim-row-(\d+)/.exec((await rows.first().textContent()).trimStart())?.[1];
  await waitUntil(async () => await firstVimRow() === '001', 'Vim opened the fixture document');
  await screen.hover();
  await page.mouse.wheel(0, 320);
  await waitUntil(async () => Number(await firstVimRow()) > 1, 'Vim scrolls its own document');
  await page.mouse.wheel(0, -640);
  await waitUntil(async () => await firstVimRow() === '001', 'Vim scrolls back to the first line');
  await write(':q!\r');
  await waitUntil(() => containsRow('wheel$ '), 'Vim returned to the shell');
  assert.deepEqual(errors, []);
  console.log('PASS: SSH/Bash draft, keyboard history, alternate screen, classic/SGR reports, broadcast isolation, Control zoom, scrollback navigation, live settings and Vim');
} finally {
  if (app) await app.close().catch(() => {});
  await fixture.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
