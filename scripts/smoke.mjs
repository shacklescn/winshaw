import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startTestServer } from '../tests/helpers/ssh-server.ts';
import { waitUntil } from './test-utils.ts';

const require=createRequire(import.meta.url);
const fixture=await startTestServer();
const profile=await mkdtemp(path.join(tmpdir(),'winshaw-e2e-'));
const local=path.join(profile,'local');await mkdir(local);
await writeFile(path.join(local,'上传 中文.txt'),'winshaw end-to-end 中文\n');
await writeFile(path.join(fixture.root,'远端说明.txt'),'remote content\n');
const artifacts=path.resolve('artifacts');await mkdir(artifacts,{recursive:true});
const executable=process.env.WINSHAW_APP||require('electron');
let app;
const errors=[];
async function shutdown(instance,graceful=false){
  if(!instance)return;
  const child=instance.process();if(child.exitCode!==null)return;
  let timer;
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const timeout=new Promise((resolve,reject)=>{timer=setTimeout(()=>{child.kill('SIGTERM');if(graceful)reject(new Error('Application did not quit within 5s'));else resolve();},5000);});
  try{await instance.evaluate(({app},normal)=>normal?app.quit():app.exit(0),graceful).catch(()=>{});await Promise.race([exited,timeout]);}finally{clearTimeout(timer);}
}
try{
  app=await electron.launch({executablePath:executable,args:process.env.WINSHAW_APP?[]:['.'],env:{...process.env,WINSHAW_DATA_DIR:profile,WINSHAW_DEV:'0'},timeout:30000});
  await app.evaluate(({dialog},logPath)=>{
    dialog.showMessageBox=async(...args)=>{const options=args.length>1?args[1]:args[0];return {response:options.title==='确认服务器身份'?1:0,checkboxChecked:false};};
    dialog.showSaveDialog=async()=>({canceled:false,filePath:logPath});
  },path.join(profile,'terminal.log'));
  const page=await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.getByRole('button',{name:'新建会话',exact:true}).first().waitFor();
  console.log('smoke: renderer ready');
  await page.screenshot({path:path.join(artifacts,'winshaw-empty.png')});
  await page.getByRole('button',{name:'新建会话',exact:true}).first().click();
  const modal=page.getByRole('dialog');
  await modal.getByLabel('会话名称',{exact:true}).fill('本地协议验收');
  await modal.getByLabel('主机地址',{exact:true}).fill(fixture.host);
  await modal.getByLabel('端口',{exact:true}).fill(String(fixture.port));
  await modal.getByLabel('用户名',{exact:true}).fill(fixture.username);
  await modal.locator('input[type="password"]').fill(fixture.password);
  await modal.getByRole('button',{name:'保存并连接'}).click();
  await waitUntil(()=>page.evaluate(async()=>{const b=await window.winshaw.bootstrap();return b.connections.some(c=>c.status==='ready');}),'SSH session ready');
  const connection=await page.evaluate(async()=>(await window.winshaw.bootstrap()).connections.find(c=>c.status==='ready'));
  assert.ok(connection);
  console.log('smoke: SSH connected through session form');
  await page.locator('.xterm-screen').first().click();
  await page.keyboard.type('echo hello-winshaw');await page.keyboard.press('Enter');
  await page.evaluate(id=>window.winshaw.exportLog(id),connection.id);
  for(let i=0;i<50;i++){if((await readFile(path.join(profile,'terminal.log'),'utf8')).includes('hello-winshaw'))break;await new Promise(r=>setTimeout(r,40));await page.evaluate(id=>window.winshaw.exportLog(id),connection.id);}
  assert.ok((await readFile(path.join(profile,'terminal.log'),'utf8')).includes('hello-winshaw'),'terminal keyboard input reaches SSH shell');
  console.log('smoke: terminal keyboard roundtrip');
  await page.screenshot({path:path.join(artifacts,'winshaw-terminal.png')});
  const second=await page.evaluate(({sessionId,password})=>window.winshaw.connect(sessionId,{password}),{sessionId:connection.sessionId,password:fixture.password});
  await page.getByRole('button',{name:'双终端分屏',exact:true}).click();
  await page.getByRole('dialog').locator('.split-option').first().click();
  await page.waitForFunction(()=>[...document.querySelectorAll('.terminal-pane')].filter(e=>e.getBoundingClientRect().width>0).length===2,undefined,{polling:100,timeout:15000});
  await page.getByRole('button',{name:'组合输入与广播',exact:true}).click();
  const targets=page.locator('.target-check input');await targets.nth(0).check();await targets.nth(1).check();
  await page.getByLabel('多行组合命令',{exact:true}).fill('echo broadcast-winshaw');
  await page.getByRole('button',{name:'发送到 2 个终端',exact:true}).click();
  for(const id of [connection.id,second.id]){
    let received=false;
    for(let i=0;i<50;i++){await page.evaluate(id=>window.winshaw.exportLog(id),id);if((await readFile(path.join(profile,'terminal.log'),'utf8')).includes('broadcast-winshaw')){received=true;break;}await new Promise(r=>setTimeout(r,40));}
    assert.ok(received,'explicit broadcast arrives at each selected terminal');
  }
  await page.getByRole('button',{name:'新增片段',exact:true}).click();
  await page.getByRole('dialog').getByLabel('名称',{exact:true}).fill('验收片段');
  await page.getByRole('dialog').getByLabel('命令',{exact:true}).fill('echo snippet-winshaw');
  await page.getByRole('dialog').getByRole('button',{name:'保存片段',exact:true}).click();
  await page.getByRole('dialog', {name:'命令片段',exact:true}).waitFor({state:'hidden'});
  assert.ok((await page.evaluate(()=>window.winshaw.bootstrap())).state.snippets.some(s=>s.name==='验收片段'&&s.command==='echo snippet-winshaw'));
  await page.getByRole('button',{name:'关闭组合输入',exact:true}).click();
  await page.getByRole('button',{name:'搜索终端 ⌘F',exact:true}).click();
  await page.getByPlaceholder('查找终端内容').fill('broadcast-winshaw');await page.getByPlaceholder('查找终端内容').press('Enter');
  assert.equal(await page.getByText('无匹配',{exact:true}).count(),0);
  await page.getByRole('button',{name:'关闭搜索',exact:true}).click();
  await page.screenshot({path:path.join(artifacts,'winshaw-split.png')});
  await page.locator('.connection-tab').nth(1).locator('.tab-close').click();
  console.log('smoke: tabs, split, explicit broadcast, snippet save and terminal search');
  await page.evaluate(local=>window.winshaw.saveSettings({localPath:local}),local);
  await page.locator('.workspace-switch button').nth(1).click();
  await page.getByLabel('本地路径',{exact:true}).fill(local);await page.getByLabel('本地路径',{exact:true}).press('Enter');
  await page.waitForFunction(()=>document.body.innerText.includes('远端说明.txt'),undefined,{polling:100,timeout:15000});
  // File operations travel through isolated preload → IPC → real SFTP, with exact bytes verified outside the app.
  await page.evaluate(async({id,local})=>{
    await window.winshaw.enqueueTransfer({source:{side:'local',path:local+'/上传 中文.txt'},destination:{side:'remote',connectionId:id,path:'/上传 中文.txt'},conflict:'skip'});
  },{id:connection.id,local});
  await waitUntil(()=>page.evaluate(async()=>{const tasks=(await window.winshaw.bootstrap()).transfers;return tasks.length>0&&tasks.every(t=>t.status==='completed');}),'upload completion');
  let uploaded;
  try{uploaded=await readFile(path.join(fixture.root,'上传 中文.txt'),'utf8');assert.equal(uploaded,'winshaw end-to-end 中文\n');}
  catch(error){console.error('upload evidence',JSON.stringify({fixtureRoot:fixture.root,fixturePort:fixture.port,files:await readdir(fixture.root),queue:(await page.evaluate(()=>window.winshaw.bootstrap())).transfers,remote:await page.evaluate(id=>window.winshaw.listFiles({side:'remote',connectionId:id,path:'/'}),connection.id)}));throw error;}
  console.log('smoke: upload bytes verified');
  await page.evaluate(async({id,local})=>{
    const doc=await window.winshaw.readText({side:'remote',connectionId:id,path:'/远端说明.txt'});
    await window.winshaw.writeText({...doc,content:'edited from winshaw\n'});
    await window.winshaw.enqueueTransfer({source:{side:'remote',connectionId:id,path:'/远端说明.txt'},destination:{side:'local',path:local+'/下载.txt'},conflict:'skip'});
  },{id:connection.id,local});
  await waitUntil(()=>page.evaluate(async()=>{const tasks=(await window.winshaw.bootstrap()).transfers;return tasks.length>=2&&tasks.every(t=>t.status==='completed');}),'download completion');
  assert.equal(await readFile(path.join(local,'下载.txt'),'utf8'),'edited from winshaw\n');
  console.log('smoke: remote edit + download bytes verified');
  await page.screenshot({path:path.join(artifacts,'winshaw-files.png')});
  if((await page.evaluate(()=>window.winshaw.bootstrap())).state.settings.theme==='light')await page.getByRole('button',{name:'切换深色主题'}).click();
  await page.screenshot({path:path.join(artifacts,'winshaw-dark.png')});
  await page.getByRole('button',{name:'切换浅色主题'}).click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='light',undefined,{polling:100,timeout:15000});
  await page.screenshot({path:path.join(artifacts,'winshaw-light.png')});
  await page.getByRole('button',{name:'切换深色主题'}).click();
  await page.getByRole('button',{name:'清除已结束',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.transfer-row').length===0,undefined,{polling:100,timeout:15000});
  const stateText=await readFile(path.join(profile,'state.json'),'utf8');
  assert.ok(stateText.includes('本地协议验收'));assert.ok(!stateText.includes(fixture.password));
  assert.deepEqual(errors,[],'no renderer errors');
  await page.evaluate(id=>window.winshaw.disconnect(id),connection.id);
  await shutdown(app,true);app=undefined;
  app=await electron.launch({executablePath:executable,args:process.env.WINSHAW_APP?[]:['.'],env:{...process.env,WINSHAW_DATA_DIR:profile,WINSHAW_DEV:'0'},timeout:30000});
  const reopened=await app.firstWindow();await reopened.getByText('本地协议验收',{exact:true}).waitFor();
  assert.equal((await reopened.evaluate(()=>window.winshaw.bootstrap())).connections.length,0);
  console.log('PASS: UI launch, session form/persistence, terminal I/O/tabs/split/search/broadcast/snippets, host trust, SFTP upload/download/edit integrity, queue clear, theme switch, normal quit/relaunch, no renderer errors');
}catch(error){
  console.error('smoke failure:',error);throw error;
}finally{
  await shutdown(app);await fixture.close();await rm(profile,{recursive:true,force:true});
}
