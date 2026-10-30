import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { READLINE_PROMPT, startReadlineServer } from '../tests/helpers/readline-server.ts';
import { waitUntil } from './test-utils.ts';

// Run against an existing build, or set WINSHAW_APP to a packaged executable.
// No production test API, real server credentials, tar execution, or build step is involved.
const require = createRequire(import.meta.url);
const fixture = await startReadlineServer({ gateAuthentication: true });
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-geometry-ui-'));
const runName = process.env.WINSHAW_GEOMETRY_RUN || (process.env.WINSHAW_APP ? 'packaged' : 'current');
const artifacts = path.resolve('artifacts', `terminal-geometry-${runName}`);
await mkdir(artifacts, { recursive: true });
const report = { executable: process.env.WINSHAW_APP || require('electron'), runName, prompt: READLINE_PROMPT,
  startedAt: new Date().toISOString(), stages: [], rendererErrors: [], failures: [] };
let app, appChild, page;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function resizeEvents() {
  return app.evaluate(() => globalThis.__winshawGeometryResizeEvents);
}

async function lastResize(id) {
  return (await resizeEvents()).filter(event => event.id === id).at(-1);
}

function pane(id) { return page.locator(`.terminal-pane[data-geometry-id="${id}"]`); }

async function settleGeometry(id) {
  await waitUntil(async () => {
    const last = await lastResize(id);
    return last && Date.now() - last.at > 250;
  }, `renderer dimensions stable for ${id}`, 5000);
  await pause(100);
}

async function domSnapshot(id) {
  return pane(id).evaluate(node => {
    const screen = node.querySelector('.xterm-screen');
    const screenRect = screen.getBoundingClientRect();
    const rowContainer = node.querySelector('.xterm-rows');
    const rows = [...rowContainer.children];
    const cursor = rowContainer.querySelector('.xterm-cursor');
    const cursorRect = cursor?.getBoundingClientRect();
    const cursorRow = cursor?.parentElement;
    const cursorX = cursor ? [...cursorRow.children].slice(0, [...cursorRow.children].indexOf(cursor))
      .reduce((count, span) => count + span.textContent.length, 0) : null;
    const cellWidth = cursorRect?.width;
    const cellHeight = rows[0]?.getBoundingClientRect().height;
    const attributeCols = Number(node.querySelector('.xterm-cols')?.textContent || getComputedStyle(screen).getPropertyValue('--xterm-cols')) || null;
    return {
      // xterm's DOM cursor is exactly one real rendered cell, including DPR rounding.
      colsEstimate: attributeCols || (cellWidth ? Math.round(screenRect.width / cellWidth) : null),
      exactColsAttribute: attributeCols,
      rows: rows.length, cellWidth, cellHeight, width: screenRect.width, height: screenRect.height,
      fontSize: getComputedStyle(rowContainer).fontSize,
      lines: rows.map(row => row.textContent.replace(/\u00a0/g, ' ')),
      cursor: cursor ? { x: cursorX, y: rows.indexOf(cursorRow), pixelX: cursorRect.x - screenRect.x,
        pixelY: cursorRect.y - screenRect.y } : null,
    };
  });
}

async function capture(name, connection, remote, command, extra = {}) {
  await settleGeometry(connection.id);
  await pane(connection.id).locator('.xterm-screen').click();
  const ipc = await lastResize(connection.id);
  const actual = await remote.snapshot();
  const dom = await domSnapshot(connection.id);
  const stage = { name, connectionId: connection.id, at: Date.now(), ipc, actual, dom, command, ...extra, failures: [] };
  const check = (condition, message) => { if (!condition) { stage.failures.push(message); report.failures.push(`${name}: ${message}`); } };
  check(actual.cols === ipc.cols && actual.rows === ipc.rows,
    `actual PTY ${actual.cols}x${actual.rows} differs from last renderer IPC ${ipc.cols}x${ipc.rows}`);
  // The IPC arguments are xterm's exact terminal.cols/rows. The DOM independently
  // confirms their physical grid; CSS rounds each span to 1/64px, which can move
  // screenWidth/cursorWidth by one column on a wide terminal.
  check(Math.abs(dom.colsEstimate - ipc.cols) <= (dom.exactColsAttribute ? 0 : 1) && dom.rows === ipc.rows,
    `rendered DOM estimate ${dom.colsEstimate}x${dom.rows} differs from renderer IPC ${ipc.cols}x${ipc.rows}`);
  if (command !== undefined) {
    const expected = READLINE_PROMPT + command;
    const expectedCursor = { x: expected.length % ipc.cols, y: Math.floor(expected.length / ipc.cols) };
    stage.expectedCursor = expectedCursor;
    const grid = dom.lines.map(line => line.padEnd(ipc.cols, ' ')).join('');
    check(grid.startsWith(expected), 'Readline prompt or command was overwritten / rendered out of order');
    check(dom.cursor?.x === expectedCursor.x && dom.cursor?.y === expectedCursor.y,
      `cursor ${dom.cursor?.x},${dom.cursor?.y} differs from ${expectedCursor.x},${expectedCursor.y}`);
    check(expectedCursor.x !== 0, 'fixture must put the final space away from column zero');
    check(Buffer.concat(remote.input).toString().endsWith(command), 'real SSH/PTY input does not end in the exact unexecuted command');
  }
  await page.screenshot({ path: path.join(artifacts, `${name}.png`) });
  report.stages.push(stage);
  console.log(`${stage.failures.length ? 'FAIL' : 'PASS'} ${name}: renderer ${ipc.cols}x${ipc.rows}; actual PTY ${actual.cols}x${actual.rows}; cursor ${dom.cursor?.x},${dom.cursor?.y}`);
  return stage;
}

async function typeReadlineDraft(name, connection, remote) {
  await settleGeometry(connection.id);
  await pane(connection.id).locator('.xterm-screen').click();
  // Ctrl-C abandons the previous draft. Ctrl-L asks real Readline to repaint at the top.
  // No Enter is sent, so even the benign echo command is never executed.
  await page.keyboard.press('Control+C');
  await page.keyboard.press('Control+L');
  await pause(120);
  const dimensions = await lastResize(connection.id);
  const prefix = `echo tar -xzf Release_Package_20261030_${name}_`;
  const targetLength = dimensions.cols * Math.max(3, Math.ceil((READLINE_PROMPT.length + prefix.length + 15) / dimensions.cols)) + 17;
  const command = prefix + 'archive_build_assets_'.repeat(Math.ceil(targetLength / 21))
    .slice(0, targetLength - READLINE_PROMPT.length - prefix.length - 2) + '- ';
  await page.keyboard.type(command, { delay: 1 });
  await waitUntil(() => Buffer.concat(remote.input).toString().endsWith(command), `real PTY received ${name} draft`);
  await pause(180);
  return capture(name, connection, remote, command);
}

async function connect(name, gated = false) {
  const before = fixture.sessions.length;
  const session = await page.evaluate(async values => window.winshaw.saveSession({ id: crypto.randomUUID(), name: values.name,
    host: values.host, port: values.port, username: values.username, auth: 'password', group: '本机 Readline 验收',
    favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] }),
  { name, host: fixture.host, port: fixture.port, username: fixture.username });
  // Start, but do not await connect: the deliberately closed auth gate keeps the renderer
  // in connecting/authenticating while xterm mounts and sends its first fit dimensions.
  await page.evaluate(({ id, password }) => {
    window.winshaw.connect(id, { password }).then(value => { window.__geometryConnected = value; }, error => { window.__geometryConnectionError = String(error); });
  }, { id: session.id, password: fixture.password });
  let connection;
  await waitUntil(async () => {
    connection = (await page.evaluate(() => window.winshaw.bootstrap())).connections.find(value => value.sessionId === session.id);
    return connection && (await resizeEvents()).some(event => event.id === connection.id);
  }, 'xterm mounted and resize IPC sent before authentication', 15000);
  await page.locator('.terminal-pane').evaluateAll((nodes, id) => {
    const untagged = nodes.filter(node => !node.dataset.geometryId);
    if (untagged.length !== 1) throw new Error(`Expected one new terminal DOM node, got ${untagged.length}`);
    untagged[0].dataset.geometryId = id;
  }, connection.id);
  if (gated) {
    await waitUntil(() => fixture.pendingAuthenticationCount > 0, 'SSH authentication is deliberately gated');
    report.beforeAuthentication = { connectionId: connection.id, status: connection.status, resizeEvents: await resizeEvents(), shellCount: fixture.sessions.length };
    assert.equal(fixture.sessions.length, before, 'no remote PTY exists when initial renderer resize is sent');
    fixture.releaseAuthentication();
  }
  await waitUntil(async () => {
    const state = await page.evaluate(() => window.winshaw.bootstrap());
    connection = state.connections.find(value => value.id === connection.id);
    if (connection?.status === 'failed') throw new Error(connection.error || 'SSH fixture connection failed');
    return connection?.status === 'ready' && fixture.sessions.length > before && fixture.sessions[before].pid;
  }, 'real bash PTY ready', 20000);
  const remote = fixture.sessions[before];
  await waitUntil(() => Buffer.concat(remote.output).toString().includes(READLINE_PROMPT), 'real bash prompt');
  await settleGeometry(connection.id);
  return { connection, remote };
}

try {
  app = await electron.launch({ executablePath: report.executable, args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' }, timeout: 30000 });
  appChild = app.process();
  await app.evaluate(({ dialog, ipcMain, app }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    globalThis.__winshawGeometryResizeEvents = [];
    ipcMain.prependListener('winshaw:terminalResize', (_event, id, cols, rows) => {
      globalThis.__winshawGeometryResizeEvents.push({ at: Date.now(), id, cols, rows });
    });
    return app.getVersion();
  }).then(version => { report.version = version; });
  page = await app.firstWindow(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.rendererErrors.push(error.message));
  await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const first = await connect('真实 Readline 初始连接', true);
  report.initialPtyRequest = first.remote.ptyRequest;
  await typeReadlineDraft('initial-connection', first.connection, first.remote);

  const toolbar = page.locator('.workspace-toolbar');
  await toolbar.getByRole('button', { name: '增大终端字号', exact: true }).click();
  await typeReadlineDraft('font-increase', first.connection, first.remote);
  await toolbar.getByRole('button', { name: '减小终端字号', exact: true }).click();
  await typeReadlineDraft('font-decrease', first.connection, first.remote);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1190, 780));
  await typeReadlineDraft('window-resize', first.connection, first.remote);
  await toolbar.getByRole('button', { name: '最大化终端', exact: true }).click();
  await typeReadlineDraft('terminal-maximize', first.connection, first.remote);
  await toolbar.getByRole('button', { name: '还原终端', exact: true }).click();
  await typeReadlineDraft('terminal-restore', first.connection, first.remote);

  const second = await connect('真实 Readline 分屏');
  await toolbar.getByRole('button', { name: '双终端分屏', exact: true }).click();
  await page.getByRole('dialog').locator('.split-option').filter({ has: page.locator('.status-dot.ready') }).first().click();
  await waitUntil(async () => await page.locator('.terminal-pane:visible').count() === 2, 'two real Readline split panes');
  await typeReadlineDraft('split-left', second.connection, second.remote);
  await typeReadlineDraft('split-right', first.connection, first.remote);
  await toolbar.getByRole('button', { name: '增大终端字号', exact: true }).click();
  await typeReadlineDraft('split-font-left', second.connection, second.remote);
  await typeReadlineDraft('split-font-right', first.connection, first.remote);
  await toolbar.getByRole('button', { name: '结束分屏', exact: true }).click();
  await typeReadlineDraft('split-end', second.connection, second.remote);

  assert.deepEqual(report.rendererErrors, [], 'no renderer errors');
  assert.deepEqual(report.failures, [], 'PTY geometry and Readline rendered prompt/input/cursor');
  console.log('PASS: real bash Readline preserves long prompt, unexecuted trailing "- ", rendered cursor, and PTY geometry through connection/font/window/maximize/split changes');
} catch (error) {
  report.error = error.stack || String(error);
  if (page) await page.screenshot({ path: path.join(artifacts, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  report.resizeEvents = app ? await resizeEvents().catch(() => []) : [];
  report.fixtureEvents = fixture.events;
  report.sessions = fixture.sessions.map(value => ({ id: value.id, pid: value.pid, ptyRequest: value.ptyRequest,
    windowChanges: value.windowChanges, actualSizes: value.actualSizes, input: Buffer.concat(value.input).toString(),
    outputBase64: Buffer.concat(value.output).toString('base64'), stderr: value.stderr }));
  await writeFile(path.join(artifacts, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  for (const session of fixture.sessions) {
    await writeFile(path.join(artifacts, `session-${session.id}.pty-output`), Buffer.concat(session.output));
    await writeFile(path.join(artifacts, `session-${session.id}.pty-input`), Buffer.concat(session.input));
  }
  if (app) {
    const child = appChild;
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); });
      try { await Promise.race([app.evaluate(({ app }) => app.exit(0)).catch(() => {}), exited]); await exited; }
      finally { clearTimeout(timer); }
    }
  }
  await fixture.close();
  await rm(profile, { recursive: true, force: true });
  report.cleanup = { appExited: !appChild || appChild.exitCode !== null || appChild.signalCode !== null,
    sessions: fixture.sessions.map(value => {
      let pidStillRunning = false;
      if (value.pid) { try { process.kill(value.pid, 0); pidStillRunning = true; } catch {} }
      return { pid: value.pid, closed: value.closed, pidStillRunning };
    }) };
  await writeFile(path.join(artifacts, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Geometry evidence: ${path.join(artifacts, 'report.json')}`);
}
