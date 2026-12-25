import test from 'node:test';
import assert from 'node:assert/strict';
import { core, flow } from '../src/main/core';

test('both hosts get identical Rust authentication prompts and saved keys do not reuse a session password', () => {
  const session = { name:'测试', host:'example.test', username:'user', port:22, auth:'key', savedKeyId:'k' };
  const key = { name:'key', fingerprint:'SHA256:fixture', encrypted:true, hasSavedPassphrase:false };
  const decision = core<{field:string;prompt:{name:string}}>('credentialPrompt', {session,key});
  assert.equal(decision.field, 'passphrase');
  assert.equal(decision.prompt.name, '解锁 SSH Key · 测试');
  assert.equal(core('credentialPrompt', {session,key:{...key,hasSavedPassphrase:true}}), null);
  assert.equal(core('credentialPrompt', {session,key,phrase:true}), null);
});

test('reconnect only rebinds disconnected channels with identical session, host, port and username', async () => {
  const session = {id:'id',host:'host',port:22,username:'user'};
  const identity = JSON.stringify(['id','host',22,'user']);
  const old = [{id:'old',status:'failed',identity}, {id:'live',status:'ready',identity},
    {id:'moved',status:'disconnected',identity:JSON.stringify(['id','host',23,'user'])}];
  const events: [string, unknown][] = [];
  await flow('openSession', {session, jump:{id:'j'}, remember:true}, (op,args) => {
    events.push([op,args]);
    if (op==='login') return {id:'new',previous:old};
  });
  assert.deepEqual(events.map(([op])=>op), ['jump','target','login','rebind','identity','mark','credentials','changed']);
  assert.deepEqual(events.find(([op])=>op==='rebind')?.[1], 'old');
  assert.deepEqual(events.find(([op])=>op==='identity')?.[1], identity);
});

test('workflow rejection stops later operations and keeps the host error intact', async () => {
  const failure = new Error('authentication cancelled');
  const events: string[] = [];
  await assert.rejects(flow('openSession', {session:{id:'id'}}, op => {
    events.push(op);
    throw failure;
  }), error => error===failure);
  assert.deepEqual(events,['target']);
});

test('Rust expands renamed folders in stable order with a different destination for their children', async () => {
  const request = {source:{side:'local',path:'/src'},destination:{side:'local',path:'/dst'}, conflict:'rename', same:true, now:12};
  const jobs: {parent?:string;task:{id:string;destination:{path:string};status:string}}[] = [];
  await flow('enqueue', request, (op,arg) => {
    if (op==='stat') return {type:'directory'};
    if (op==='exists') return true;
    if (op==='unused') return {side:'local',path:'/dst (1)'};
    if (op==='list') return {path:'/src',entries:[{name:'中文',type:'file',size:5},{name:'link',type:'symlink'}]};
    if (op==='stage') { jobs.push(arg as typeof jobs[number]); return; }
    assert.fail(op);
  });
  assert.equal(jobs.length,3);
  assert.equal(jobs[1].task.destination.path,'/dst (1)/中文');
  assert.equal(jobs[1].parent,jobs[0].task.id);
  assert.equal(jobs[2].task.status,'skipped');
});

test('host store accepts fingerprints only and strips invalid data on startup', () => {
  const good = {'example.test:22':'SHA256:AbCd'};
  assert.deepEqual(core('loadHosts',{...good,unknown:'bad'}),good);
  assert.throws(()=>core('trustHost',{hosts:good,key:'example.test:22',fingerprint:'invalid'}),/指纹/);
});

test('two concurrent Rust file operations never exchange host capabilities', async () => {
  const read = (name:string,content:string) => flow<{content:string}>('readText', {
    location:{side:'local',path:name}
  }, async (op,input) => {
    if (op==='stat') {
      assert.equal((input as {path:string}).path,name);
      return {type:'file',size:content.length,mtime:100};
    }
    assert.equal(op,'read');
    await new Promise<void>(resolve=>setImmediate(resolve));
    return {content,size:content.length};
  });
  const docs=await Promise.all([read('/a','first'),read('/b','second')]);
  assert.deepEqual(docs.map(d=>d.content),['first','second']);
});
