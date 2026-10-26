import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Store, normalizeSession, parseOpenSSH } from '../src/main/store';

const sample = {id:'host-one',name:'测试服务器',group:'生产',host:'example.test',port:22,
  username:'deploy',auth:'password' as const,favorite:false,color:'#66d5b5',tags:[],keepalive:30,remotePath:'.',tunnels:[]};
test('rejects invalid destination fields and tunnel ports before saving', () => {
  for (const patch of [{host:'host\nProxyCommand evil'},{port:0},{port:65536},{username:''},{auth:'shell'},
    {tunnels:[{id:'t',kind:'local',bindPort:22,targetHost:'localhost',targetPort:70000}]}]) {
    assert.throws(() => normalizeSession({...sample,...patch}));
  }
  assert.equal(normalizeSession({...sample,host:'2001:db8::1'}).host, '2001:db8::1');
});
test('persists allowed fields only and exports never contain a credential', async () => {
  const dir=mkdtempSync(join(tmpdir(),'winshaw-store-'));
  const key=randomBytes(32);
  const codec={encrypt:async(text:string)=>{const iv=randomBytes(12);const c=createCipheriv('aes-256-gcm',key,iv);const b=Buffer.concat([c.update(text),c.final()]);return Buffer.concat([iv,c.getAuthTag(),b]);},
    decrypt:async(data:Buffer)=>{const d=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));d.setAuthTag(data.subarray(12,28));return Buffer.concat([d.update(data.subarray(28)),d.final()]).toString();}};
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
