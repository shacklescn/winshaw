import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Store, normalizeSession, parseOpenSSH } from '../src/main/store';

const sample = {id:'host-one',name:'测试服务器',group:'生产',host:'example.test',port:22,
  username:'deploy',auth:'password' as const,favorite:false,color:'#66d5b5',tags:[],keepalive:30,remotePath:'.',tunnels:[]};
function secretCodec() {
  const key=randomBytes(32);
  return {encrypt:async(text:string)=>{const iv=randomBytes(12);const c=createCipheriv('aes-256-gcm',key,iv);const b=Buffer.concat([c.update(text),c.final()]);return Buffer.concat([iv,c.getAuthTag(),b]);},
    decrypt:async(data:Buffer)=>{const d=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));d.setAuthTag(data.subarray(12,28));return Buffer.concat([d.update(data.subarray(28)),d.final()]).toString();}};
}
test('wheel arrow compatibility is opt-in for old profiles and survives unrelated preference changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-wheel-settings-'));
  try {
    writeFileSync(join(dir, 'state.json'), JSON.stringify({
      version: 1, sessions: [sample], settings: { fontSize: 18, theme: 'dark' }
    }));
    const store = new Store(dir);
    assert.equal(store.read().settings.terminalWheelSendsArrows, false);
    store.saveSettings({ terminalWheelSendsArrows: true });
    store.saveSettings({ fontSize: 19 });
    const restored = new Store(dir);
    assert.equal(restored.read().settings.terminalWheelSendsArrows, true);
    assert.equal(restored.read().settings.theme, 'dark');
    assert.equal(restored.read().settings.fontSize, 19);
    restored.saveSettings({ terminalWheelSendsArrows: false });
    restored.saveSettings({ terminalWheelSendsArrows: 'yes' as unknown as boolean });
    assert.equal(new Store(dir).read().settings.terminalWheelSendsArrows, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects invalid destination fields and tunnel ports before saving', () => {
  for (const patch of [{host:'host\nProxyCommand evil'},{port:0},{port:65536},{username:''},{auth:'shell'},
    {tunnels:[{id:'t',kind:'local',bindPort:22,targetHost:'localhost',targetPort:70000}]}]) {
    assert.throws(() => normalizeSession({...sample,...patch}));
  }
  assert.equal(normalizeSession({...sample,host:'2001:db8::1'}).host, '2001:db8::1');
});
test('persists allowed fields only and exports never contain a credential', async () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-store-'));
  const codec=secretCodec();
  try {
    const store=new Store(dir,codec);
    store.saveSession({...sample,password:'must-not-leak',privateKey:'secret'} as any);
    await store.setCredentials(sample.id,{password:'very-sensitive',remember:true});
    assert.equal(store.read().sessions[0].hasSavedSecret,true);
    assert.equal(store.getCredentials(sample.id)?.password,'very-sensitive');
    assert.ok(!readFileSync(join(dir,'state.json'),'utf8').includes('sensitive'));
    assert.ok(!readFileSync(join(dir,'secrets.json'),'utf8').includes('sensitive'));
    const exported=JSON.parse(store.exportSessions());
    assert.equal(exported.sessions[0].password,undefined);
    assert.equal(exported.sessions[0].privateKey,undefined);
    assert.ok(!store.exportSessions().includes('very-sensitive'));
    const restored=new Store(dir,codec);await restored.initializeSecrets();
    assert.equal(restored.getCredentials(sample.id)?.password,'very-sensitive');
    assert.equal(restored.read().sessions[0].name,'测试服务器');
    restored.deleteSession(sample.id);
    assert.equal(restored.getCredentials(sample.id),undefined);
    assert.equal(restored.read().sessions.length,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('invalid import is atomic and valid import reassigns IDs including jumps', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-import-'));
  try {
    const store=new Store(dir);store.saveSession(sample);
    assert.throws(()=>store.importSessions(JSON.stringify({sessions:[sample,{...sample,port:-1}]}),'json'));
    assert.equal(store.read().sessions.length,1);
    const result=store.importSessions(JSON.stringify({sessions:[sample,{...sample,id:'host-two',jumpSessionId:'host-one'}]}),'json');
    assert.equal(result.sessions.length,2);assert.notEqual(result.sessions[0].id,'host-one');
    assert.equal(result.sessions[1].jumpSessionId,result.sessions[0].id);
    assert.ok(!result.sessions.some(s=>s.hasSavedSecret));
    assert.throws(()=>store.saveSession({...sample,jumpSessionId:'host-one'}));
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('OpenSSH import uses literal hosts and reports unsupported directives', () => {
  const parsed=parseOpenSSH(`Host prod\n HostName 192.0.2.10\n User deploy\n Port 2222\n IdentityFile "~/.ssh/key with space"\n ServerAliveInterval 45\n ProxyCommand echo unsafe\nHost *.internal\n User root\nInclude ~/.ssh/other\n`);
  assert.equal(parsed.sessions.length,1);
  assert.equal(parsed.sessions[0].port,2222);assert.equal(parsed.sessions[0].username,'deploy');
  assert.equal(parsed.sessions[0].keepalive,45);assert.equal(parsed.sessions[0].auth,'key');
  assert.ok(parsed.sessions[0].privateKeyPath?.endsWith('/.ssh/key with space'));
  assert.ok(parsed.warnings.some(w=>w.includes('ProxyCommand')));
  assert.ok(parsed.warnings.some(w=>w.includes('*.internal')));
  assert.ok(parsed.warnings.some(w=>w.includes('Include')));
});

test('migrates legacy sessions into persisted distinct groups without changing version', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    writeFileSync(join(dir,'state.json'),JSON.stringify({version:1,sessions:[sample,{...sample,id:'same-group'},
      {...sample,id:'no-group',group:''},{...sample,id:'literal-group',group:'未分组'}]}));
    const store=new Store(dir);
    assert.deepEqual(store.read().groups,['生产','未分组']);
    const persisted=JSON.parse(readFileSync(join(dir,'state.json'),'utf8'));
    assert.equal(persisted.version,1);
    assert.deepEqual(persisted.groups,['生产','未分组']);
    assert.deepEqual(new Store(dir).read().groups,['生产','未分组']);
    assert.equal(store.findSession('no-group')?.group,'');
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('empty groups persist across restart and returned state cannot mutate the store', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);
    const state=store.createGroup('  海外 / 测试  ');
    assert.deepEqual(state.groups,['海外 / 测试']);
    assert.equal(state.sessions.length,0);
    state.groups.push('must-not-persist');
    assert.deepEqual(new Store(dir).read().groups,['海外 / 测试']);
    assert.deepEqual(store.read().groups,['海外 / 测试']);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('saving sessions registers groups and deleting the final session preserves empty groups', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);
    store.saveSession(sample);
    store.saveSession({...sample,group:'预发布'});
    assert.deepEqual(store.read().groups,['生产','预发布']);
    store.deleteSession(sample.id);
    const restored=new Store(dir);
    assert.deepEqual(restored.read().groups,['生产','预发布']);
    assert.equal(restored.read().sessions.length,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('saving a session rejects explicit invalid groups instead of silently moving it elsewhere', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);store.saveSession(sample);
    const before=store.read();const persisted=readFileSync(join(dir,'state.json'),'utf8');
    for(const group of [null,7,{},[], 'x'.repeat(121),'bad\nname','bad\u007fname','\t']) {
      assert.throws(()=>store.saveSession({...sample,group}));
      assert.deepEqual(store.read(),before);
      assert.equal(readFileSync(join(dir,'state.json'),'utf8'),persisted);
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('session group saving validates the trimmed name while preserving empty and legacy defaults', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);
    assert.equal(store.saveSession({...sample,group:`  ${'x'.repeat(120)}  `}).group,'x'.repeat(120));
    assert.equal(store.saveSession({...sample,group:'  '}).group,'');
    assert.equal(store.saveSession({...sample,group:undefined}).group,'默认分组');
    assert.equal(normalizeSession({...sample,group:'x'.repeat(121)}).group,'默认分组','legacy loading remains compatible');
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('renaming and deleting groups move sessions while preserving credentials and references', async () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  const codec=secretCodec();
  try {
    const store=new Store(dir,codec);
    store.saveSession(sample);
    store.saveSession({...sample,id:'host-two',group:'其他',jumpSessionId:sample.id});
    await store.setCredentials(sample.id,{password:'group-credential',remember:true});
    store.saveBookmarks([{id:'logs',name:'日志',path:'/var/log',side:'remote',sessionId:sample.id}]);
    const encrypted=readFileSync(join(dir,'secrets.json'),'utf8');
    const before=store.read();
    const renamed=store.renameGroup('生产','  生产 / 东区  ');
    assert.deepEqual(renamed.groups,['生产 / 东区','其他']);
    assert.equal(renamed.sessions.find(s=>s.id===sample.id)?.group,'生产 / 东区');
    const removed=store.deleteGroup('生产 / 东区');
    assert.deepEqual(removed.groups,['其他']);
    assert.deepEqual(removed.sessions,before.sessions.map(s=>s.id===sample.id?{...s,group:''}:s));
    assert.deepEqual(removed.bookmarks,before.bookmarks);
    assert.equal(store.getCredentials(sample.id)?.password,'group-credential');
    assert.equal(readFileSync(join(dir,'secrets.json'),'utf8'),encrypted);
    const restored=new Store(dir,codec);await restored.initializeSecrets();
    assert.equal(restored.getCredentials(sample.id)?.password,'group-credential');
    assert.equal(restored.findSession('host-two')?.jumpSessionId,sample.id);
    assert.equal(restored.findSession(sample.id)?.group,'');
    assert.deepEqual(restored.read().groups,['其他']);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('literal ungrouped name remains separate from an empty session group', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);
    store.saveSession({...sample,group:''});
    store.saveSession({...sample,id:'literal-group',group:'未分组'});
    store.renameGroup('未分组','命名分组');
    assert.equal(store.findSession(sample.id)?.group,'');
    assert.equal(store.findSession('literal-group')?.group,'命名分组');
    assert.deepEqual(store.read().groups,['命名分组']);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('rejects invalid, duplicate and missing group mutations without changing state or disk', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);store.createGroup('生产');store.createGroup('测试');
    const before=store.read();const persisted=readFileSync(join(dir,'state.json'),'utf8');
    const invalid=[null,undefined,42,'','  ','bad\nname','bad\u007fname','x'.repeat(121)];
    const operations=[
      ...invalid.map(value=>()=>store.createGroup(value as string)),
      ...invalid.map(value=>()=>store.renameGroup('生产',value as string)),
      ...invalid.map(value=>()=>store.deleteGroup(value as string)),
      ()=>store.createGroup(' 生产 '),()=>store.renameGroup('生产','测试'),()=>store.renameGroup('生产','生产'),
      ()=>store.renameGroup('不存在','新名字'),()=>store.deleteGroup('不存在')
    ];
    for(const operation of operations){assert.throws(operation);assert.deepEqual(store.read(),before);assert.equal(readFileSync(join(dir,'state.json'),'utf8'),persisted);}
    assert.equal(store.createGroup('x'.repeat(120)).groups.at(-1),'x'.repeat(120));
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('failed state writes do not partially apply group, session or import mutations', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  const statePath=join(dir,'state.json');const backupPath=join(dir,'state.backup');
  try {
    const store=new Store(dir);store.saveSession(sample);
    const before=store.read();const persisted=readFileSync(statePath,'utf8');
    renameSync(statePath,backupPath);mkdirSync(statePath);
    for(const operation of [()=>store.createGroup('新分组'),()=>store.renameGroup('生产','新名字'),()=>store.deleteGroup('生产'),
      ()=>store.saveSession({...sample,group:'会话新组'}),()=>store.importSessions(JSON.stringify({groups:['导入空组'],sessions:[]}), 'json')]) {
      assert.throws(operation);assert.deepEqual(store.read(),before);
    }
    rmSync(statePath,{recursive:true});renameSync(backupPath,statePath);
    assert.equal(readFileSync(statePath,'utf8'),persisted);
    assert.deepEqual(new Store(dir).read(),before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('JSON import and export retain empty groups and accept legacy session-only forms', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));const other=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);store.createGroup('空目录');store.saveSession(sample);
    const exported=JSON.parse(store.exportSessions());
    assert.deepEqual(exported.groups,['空目录','生产']);
    const restored=new Store(other);restored.importSessions(JSON.stringify(exported),'json');
    assert.deepEqual(restored.read().groups,['空目录','生产']);
    assert.notEqual(restored.read().sessions[0].id,sample.id);
    restored.importSessions(JSON.stringify([{...sample,group:'旧数组'}]),'json');
    restored.importSessions(JSON.stringify({sessions:[{...sample,group:'旧对象'}]}),'json');
    restored.importSessions(JSON.stringify({groups:['空目录',' 新空目录 ','新空目录'],sessions:[]}), 'json');
    assert.deepEqual(new Store(other).read().groups,['空目录','生产','旧数组','旧对象','新空目录']);
  } finally {rmSync(dir,{recursive:true,force:true});rmSync(other,{recursive:true,force:true});}
});

test('invalid imported groups are rejected before any sessions or groups are added', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-groups-'));
  try {
    const store=new Store(dir);store.saveSession(sample);
    const before=store.read();const persisted=readFileSync(join(dir,'state.json'),'utf8');
    for(const groups of [null,'not-an-array',['valid',''],['bad\nname'],[7],['x'.repeat(121)]]) {
      assert.throws(()=>store.importSessions(JSON.stringify({groups,sessions:[{...sample,group:'must-not-appear'}]}),'json'));
      assert.deepEqual(store.read(),before);assert.equal(readFileSync(join(dir,'state.json'),'utf8'),persisted);
    }
    assert.throws(()=>store.importSessions(JSON.stringify({groups:['must-not-appear'],sessions:[{...sample,port:0}]}),'json'));
    assert.deepEqual(store.read(),before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('saved key references persist and duplicate without exporting private material', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-saved-key-reference-'));
  try {
    const store=new Store(dir);
    const saved=store.saveSession({...sample,auth:'key',savedKeyId:'saved-key-one',privateKey:'private-material',passphrase:'private-passphrase'});
    assert.equal(saved.savedKeyId,'saved-key-one');
    store.saveSession({...saved,id:'copy-session',name:'Copy'});
    const restored=new Store(dir);
    assert.deepEqual(restored.read().sessions.map(session=>session.savedKeyId),['saved-key-one','saved-key-one']);
    const exported=JSON.parse(restored.exportSessions());
    assert.equal(exported.sessions[0].savedKeyId,'saved-key-one');
    assert.equal(restored.exportSessions().includes('private-material'),false);
    assert.equal(restored.exportSessions().includes('private-passphrase'),false);
    assert.equal(restored.saveSession({...saved,auth:'password'}).savedKeyId,undefined);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('invalid saved key identifiers and conflicting key sources cannot change stored sessions', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-saved-key-reference-'));
  try {
    const store=new Store(dir);store.saveSession(sample);
    const before=store.read(),persisted=readFileSync(join(dir,'state.json'),'utf8');
    for(const savedKeyId of [null,7,'contains/slash','__proto__','constructor','prototype','x'.repeat(129)]) {
      assert.throws(()=>store.saveSession({...sample,auth:'key',savedKeyId}));
      assert.deepEqual(store.read(),before);assert.equal(readFileSync(join(dir,'state.json'),'utf8'),persisted);
    }
    assert.throws(()=>store.saveSession({...sample,auth:'key',savedKeyId:'saved-key-one',privateKeyPath:'/tmp/other-key'}));
    assert.deepEqual(store.read(),before);assert.equal(readFileSync(join(dir,'state.json'),'utf8'),persisted);
    assert.equal(store.saveSession({...sample,auth:'key',privateKeyPath:'/tmp/legacy-key'}).privateKeyPath,'/tmp/legacy-key');
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('session JSON imports clear saved key references and require explicit key selection', () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-saved-key-import-'));
  try {
    const store=new Store(dir);store.createGroup('empty-group');
    const result=store.importSessions(JSON.stringify({groups:['imported-empty'],sessions:[
      {...sample,auth:'key',savedKeyId:'existing-local-key'},
      {...sample,id:'other-host',name:'Other host',auth:'key',savedKeyId:'missing-remote-key'},
      {...sample,id:'legacy-path',name:'Legacy path',auth:'key',privateKeyPath:'/tmp/legacy-key'}
    ]}),'json');
    assert.deepEqual(result.sessions.map(session=>session.savedKeyId),[undefined,undefined,undefined]);
    assert.equal(result.sessions[2].privateKeyPath,'/tmp/legacy-key');
    assert.equal(result.warnings.length,2);
    assert.ok(result.warnings.every(warning=>warning.includes('Key')));
    assert.ok(result.warnings.some(warning=>warning.includes('Other host')));
    assert.deepEqual(new Store(dir).read().groups,['empty-group','imported-empty','生产']);
    assert.equal(new Store(dir).read().sessions.some(session=>session.savedKeyId),false);
    const before=store.read();
    assert.throws(()=>store.importSessions(JSON.stringify([{...sample,auth:'key',savedKeyId:'bad/ref'}]),'json'));
    assert.deepEqual(store.read(),before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
