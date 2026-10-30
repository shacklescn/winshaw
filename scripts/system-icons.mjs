import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';
const require = createRequire(import.meta.url);
const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-system-icons-'));
const servers = []; let app;
const close = async () => {
  if (!app) return; const child = app.process();
  if (child.exitCode === null && child.signalCode === null) { let timer; const exited = new Promise(resolve => { child.once('exit', resolve); timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000); }); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await exited; clearTimeout(timer); }
  app = undefined;
};
const launch = async () => {
  app = await electron.launch({ executablePath: process.env.WINSHAW_APP || require('electron'), args: process.env.WINSHAW_APP ? [] : ['.'], env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV: '0' } });
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  const page = await app.firstWindow(); await page.getByRole('button', { name: '新建会话', exact: true }).first().waitFor(); return page;
};
try {
  let page = await launch(); const errors = []; const watch = () => page.on('pageerror', error => errors.push(error.message)); watch();
  const examples = [['Ubuntu', 'Linux\nID=ubuntu\n'], ['CentOS', 'Linux\nID=centos\n'], ['macOS', 'Darwin\n'], ['Windows', 'Win32NT\n'], ['FreeBSD', 'FreeBSD\n']];
  for (const [label, output] of examples) {
    const server = await startTestServer({ exec: command => label === 'Windows' && !command.startsWith('powershell.exe ') ? { code: 127 } : { stdout: output } }); servers.push(server);
    const session = await page.evaluate(value => window.winshaw.saveSession(value), { id: crypto.randomUUID(), name: `${label} 验收`, group: '系统识别', host: server.host, port: server.port, username: server.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
    await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: server.password });
    await waitUntil(() => page.locator('.session-item').filter({ hasText: `${label} 验收` }).getByRole('img', { name: label, exact: true }).isVisible(), `${label} sidebar icon follows actual SSH detection`, 2500);
  }
  const marks = await page.locator('.sidebar .system-icon').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-system')));
  assert.deepEqual([...marks].sort(), ['centos', 'freebsd', 'macos', 'ubuntu', 'windows']);
  await close(); page = await launch(); watch();
  assert.deepEqual(await page.locator('.sidebar .system-icon').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-system'))), marks, 'last observed system marks survive restart without reconnecting');
  const artifacts = path.resolve('artifacts'); await mkdir(artifacts, { recursive: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1060, 700));
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await waitUntil(() => page.evaluate(theme => document.documentElement.dataset.theme === theme, theme), 'theme');
    await page.screenshot({ path: path.join(artifacts, `winshaw-system-icons-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log('PASS: Ubuntu/CentOS/macOS/Windows/FreeBSD icons follow real SSH exec metadata, Windows fallback, cached sidebar survives restart, minimum-window themes');
} finally { await close(); for (const server of servers) await server.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
