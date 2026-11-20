import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';
import { LINUX_DISTRIBUTIONS, remoteSystemLabel } from '../src/shared/remote-system.ts';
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
  const canonical = [
    ...LINUX_DISTRIBUTIONS.map(distribution => ({ system: { family: 'linux', distribution }, output: `Linux\nID=${distribution}\n` })),
    { system: { family: 'linux' }, output: 'Linux\nID=other\n' },
    { system: { family: 'macos' }, output: 'Darwin\n' },
    { system: { family: 'windows' }, output: 'Win32NT\n' },
    { system: { family: 'freebsd' }, output: 'FreeBSD\n' },
  ];
  for (const { system, output } of canonical) {
    const label = remoteSystemLabel(system);
    const server = await startTestServer({ exec: command => label === 'Windows' && !command.startsWith('powershell.exe ') ? { code: 127 } : { stdout: output } }); servers.push(server);
    const session = await page.evaluate(value => window.winshaw.saveSession(value), { id: crypto.randomUUID(), name: `${label} 验收`, group: '系统识别', host: server.host, port: server.port, username: server.username, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: [] });
    await page.evaluate(({ id, password }) => window.winshaw.connect(id, { password }), { id: session.id, password: server.password });
    await waitUntil(() => page.locator('.session-item').filter({ hasText: `${label} 验收` }).getByRole('img', { name: label, exact: true }).isVisible(), `${label} sidebar icon follows actual SSH detection`, 2500);
  }
  await page.evaluate(() => window.winshaw.saveSession({
    id: crypto.randomUUID(), name: 'SSH 验收', group: '系统识别', host: 'unknown.invalid', port: 22, username: 'test',
    auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 30, remotePath: '/', tunnels: []
  }));
  await page.locator('.sidebar').getByRole('img', { name:'SSH', exact:true }).waitFor();
  const marks = await page.locator('.sidebar .system-icon').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-system')));
  assert.deepEqual([...marks].sort(), [...canonical.map(({system}) => system.distribution ?? system.family), 'unknown'].sort());
  await close(); page = await launch(); watch();
  assert.deepEqual(await page.locator('.sidebar .system-icon').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-system'))), marks, 'last observed system marks survive restart without reconnecting');
  const artifacts = path.resolve('artifacts'); await mkdir(artifacts, { recursive: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => !window.getParentWindow()).setSize(1060, 700));
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => window.winshaw.saveSettings({ theme }), theme);
    await waitUntil(() => page.evaluate(theme => document.documentElement.dataset.theme === theme, theme), 'theme');
    const visuals = await page.locator('.sidebar .system-icon').evaluateAll(nodes => nodes.map(node => {
      const svg = node.querySelector('svg');
      const img = node.querySelector('img');
      const box = node.getBoundingClientRect();
      return {
        label: node.getAttribute('aria-label'),
        artwork: svg?.innerHTML || img?.currentSrc,
        loaded: !!svg || (!!img && img.complete && img.naturalWidth > 0),
        letterBadge: !!svg?.querySelector('text'),
        width: box.width, height: box.height,
      };
    }));
    for (const icon of visuals) {
      assert.ok(icon.loaded && icon.artwork, `offline artwork for ${icon.label}`);
      assert.ok(!icon.letterBadge, `replace the letter badge for ${icon.label}`);
      assert.ok(icon.width >= 16 && icon.width === icon.height, `square session icon for ${icon.label}`);
    }
    assert.equal(new Set(visuals.map(icon => icon.artwork)).size, visuals.length, 'each recognized system has distinct artwork');
    await page.screenshot({ path: path.join(artifacts, `winshaw-system-icons-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
  console.log('PASS: all 13 distributions, Linux, macOS, Windows, FreeBSD and unknown SSH render distinct offline icons in both themes; Windows fallback and restart cache verified');
} finally { await close(); for (const server of servers) await server.close(); await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
