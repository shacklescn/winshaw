import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitUntil } from './test-utils.ts';

const profile = await mkdtemp(path.join(tmpdir(), 'winshaw-export-'));
const output = path.join(profile, 'selection.json');
let app;
try {
  app = await electron.launch({
    executablePath: process.env.WINSHAW_APP || createRequire(import.meta.url)('electron'),
    args: process.env.WINSHAW_APP ? [] : ['.'],
    env: { ...process.env, WINSHAW_DATA_DIR: profile, WINSHAW_DEV:'0' }
  });
  await app.evaluate(({ dialog, BrowserWindow }, output) => {
    BrowserWindow.getAllWindows()[0].setSize(1060, 700);
    globalThis.exportTestSaves = 0;
    globalThis.exportTestCancel = true;
    dialog.showSaveDialog = async () => {
      globalThis.exportTestSaves++;
      if (globalThis.exportTestHold) {
        globalThis.exportTestHold = false;
        await new Promise(resolve => { globalThis.releaseExportTestDialog = resolve; });
      }
      return globalThis.exportTestCancel ? { canceled:true } : { canceled:false, filePath:output };
    };
  }, output);
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const sidebar = page.getByRole('button', {name:'导出', exact:true});
  await sidebar.waitFor();
  const ids = await page.evaluate(async () => {
    const result = {};
    for (const group of ['生产', '开发', '空分组', '未分组']) await window.winshaw.createGroup(group);
    for (const [group, name, jump] of [['开发','网关'], ['开发','调试'], ['生产','业务一','网关'], ['生产','业务二'], ['','本地测试']]) {
      const id = crypto.randomUUID();
      await window.winshaw.saveSession({ id, group, name, host:'example.invalid', port:22, username:'test', auth:'password', favorite:false,
        color:'#5588aa', tags:[], keepalive:30, remotePath:'/', tunnels:[], jumpSessionId: result[jump] });
      result[name] = id;
    }
    return result;
  });
  const dialog = page.getByRole('dialog', {name:'导出会话', exact:true});
  const cb = name => dialog.getByRole('checkbox', {name,exact:true});
  const button = name => dialog.getByRole('button', {name,exact:true});
  await sidebar.click();
  await dialog.waitFor({timeout:2500});
  assert.equal(await app.evaluate(() => globalThis.exportTestSaves), 0, 'choose before opening native save');
  assert.ok(await button('导出…').isDisabled());
  await cb('分组 生产').check();
  await cb('分组 开发').check();
  await cb('会话 调试').uncheck();
  assert.ok(await cb('分组 开发').evaluate(node => node.indeterminate));
  await cb('分组 空分组').check();
  await page.keyboard.press('Meta+k');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)), 'app shortcuts preserve modal focus');
  const footer = await dialog.locator('footer').boundingBox();
  assert.ok(footer.y + footer.height <= await page.evaluate(() => window.innerHeight));
  const evidence = path.resolve('artifacts/0.4.4');
  await mkdir(evidence, {recursive:true});
  await page.screenshot({path:path.join(evidence,'winshaw-session-export.png')});
  await button('导出…').click();
  await button('导出…').waitFor();
  assert.ok(await cb('会话 业务二').isChecked(), 'canceling native save preserves selection');
  await app.evaluate(() => { globalThis.exportTestCancel = false; globalThis.exportTestHold = true; });
  await button('导出…').click();
  await waitUntil(() => app.evaluate(() => typeof globalThis.releaseExportTestDialog === 'function'), 'save dialog opened');
  await page.evaluate(async id => {
    const original = (await window.winshaw.bootstrap()).state.sessions.find(s => s.id === id);
    await window.winshaw.saveSession({...original, name:'保存期间更名'});
    await window.winshaw.saveSession({...original, id:crypto.randomUUID(), name:'保存期间新增'});
  }, ids['业务二']);
  await app.evaluate(() => globalThis.releaseExportTestDialog());
  await dialog.waitFor({state:'hidden'});
  const read = async () => JSON.parse(await readFile(output, 'utf8'));
  const batch = await read();
  assert.equal(batch.sessions.find(s => s.id === ids['业务二']).name, '业务二');
  assert.deepEqual(batch.sessions.map(item => item.id).sort(), [ids['网关'],ids['业务一'],ids['业务二']].sort());
  assert.deepEqual(batch.groups.sort(), ['开发','生产','空分组'].sort());
  assert.equal(batch.sessions.find(s => s.id === ids['业务一']).jumpSessionId, ids['网关']);

  await page.getByRole('menubar').getByRole('menuitem', {name:'文件',exact:true}).click();
  await page.getByRole('menuitem', {name:'导出会话',exact:true}).click();
  await dialog.waitFor();
  assert.ok(await button('导出…').isDisabled(), 'each open starts empty');
  await button('全选').click();
  assert.ok(await cb('分组 未分组').isChecked() && await cb('分组 未分组（默认）').isChecked());
  await button('清空').click();
  await cb('会话 业务一').check();
  assert.ok(await button('仅导出所选').isEnabled());
  await button('选中所需跳板').click();
  assert.ok(await cb('会话 网关').isChecked());
  await cb('会话 网关').uncheck();
  await button('仅导出所选').click();
  await dialog.waitFor({state:'hidden'});
  const noJump = await read();
  assert.deepEqual(noJump.sessions.map(s => s.id), [ids['业务一']]);
  assert.equal(noJump.sessions[0].jumpSessionId, undefined);
  assert.equal(await page.evaluate(async id => (await window.winshaw.bootstrap()).state.sessions.find(s => s.id === id).jumpSessionId, ids['业务一']), ids['网关']);

  await sidebar.click();
  await cb('分组 空分组').focus(); await page.keyboard.press('Space');
  await button('导出…').click();
  await dialog.waitFor({state:'hidden'});
  const empty = await read();
  assert.deepEqual(empty.groups, ['空分组']);
  assert.deepEqual(empty.sessions, []);
  const saves = await app.evaluate(() => globalThis.exportTestSaves);
  await sidebar.click(); await cb('分组 生产').check(); await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await app.evaluate(() => globalThis.exportTestSaves), saves);
  assert.deepEqual(errors, []);
  console.log('PASS: both export entry points, whole/partial groups, mixed selection, ungrouped names, empty group, native cancel, exact JSON and explicit jump handling');
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, {recursive:true,force:true,maxRetries:3,retryDelay:100});
}
