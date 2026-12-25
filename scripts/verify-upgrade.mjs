// Round-trip real releases using only a new profile/volume and generated test secrets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { _electron as electron } from 'playwright';

const old = process.env.WINSHAW_BASE_VERSION || '0.4.6';
assert.match(old, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
const {version} = JSON.parse(await readFile('package.json','utf8'));
const password = randomBytes(24).toString('hex');
const privateKey = generateKeyPairSync('ec', {namedCurve:'prime256v1'}).privateKey.export({type:'sec1',format:'pem'}).toString();
let key, host, target;

async function check(rpc, step) {
  assert.equal((await rpc('bootstrap')).version, step === 1 ? version : old);
  if (step === 0) {
    await rpc('createGroup','空分组');
    key = await rpc('importSSHKey',{name:'测试 Key',source:{kind:'text',text:privateKey}});
    host = await rpc('saveSession',{name:'测试跳板',group:'测试',host:'example.invalid',port:22,username:'test',auth:'password'}, {remember:true,password});
    target = await rpc('saveSession',{name:'目标',group:'测试',host:'target.invalid',port:2222,username:'test',auth:'key',savedKeyId:key.id,jumpSessionId:host.id});
    await rpc('saveSettings',{fontSize:17,theme:'dark'});
    await rpc('saveAIConfig',{provider:'compatible',baseUrl:'https://example.invalid/v1',model:'fixture',apiKey:password});
  }
  const {state} = await rpc('bootstrap');
  assert.equal(state.sessions.length,2);
  assert.equal(state.settings.fontSize,17);
  assert.equal(state.settings.theme,'dark');
  assert.equal(state.sessions.find(s=>s.id===host.id).hasSavedSecret,true);
  assert.equal(state.sessions.find(s=>s.id===target.id).jumpSessionId,host.id);
  assert.equal(state.sessions.find(s=>s.id===target.id).savedKeyId,key.id);
  assert.equal(state.sessions[0].group,step===2?'新组':'测试');
  assert.ok(state.groups.includes('空分组'));
  assert.equal((await rpc('aiConfig')).hasApiKey,true);
  assert.deepEqual(await rpc('listSSHKeys'),[key]);
  if (step===1) await rpc('renameGroup','测试','新组');
}

async function mac(profile,release,step) {
  const executablePath=path.resolve('release',release,'mac-arm64/winshaw.app/Contents/MacOS/winshaw');
  const app=await electron.launch({executablePath,env:{...process.env,WINSHAW_DATA_DIR:profile,WINSHAW_DEV:'0'}});
  try {
    const page=await app.firstWindow();
    await page.waitForFunction(()=>!!window.winshaw);
    const rpc=(method,...args)=>page.evaluate(([method,args])=>window.winshaw[method](...args), [method,args]);
    await check(rpc,step);
    const file=path.join(profile,'fixture.key');
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
    await rpc('exportSSHKey',key.id);
    assert.ok(await readFile(file,'utf8')===privateKey,'macOS must unlock the original key');
  } finally { await app.close(); }
}

function docker(...args) {
  return execFileSync('docker',args,{encoding:'utf8',env:{...process.env,WINSHAW_PASSWORD:password}}).trim();
}
async function container(volume,release,step) {
  const baseline = old === '0.4.6' ? 'qinwenxiang/winshaw:0.4.6' : 'winshaw-web:'+old;
  const image=release===old ? (process.env.WINSHAW_BASE_IMAGE || baseline) : 'winshaw-web:'+version;
  const id=docker('run','--pull=never','--rm','-d','--platform',step===1?'linux/amd64':'linux/arm64',
    '-v',volume+':/data','-p','127.0.0.1::3000','-e','WINSHAW_PASSWORD',image);
  try {
    const url='http://'+docker('port',id,'3000/tcp');
    const headers={'Content-Type':'application/json','X-Winshaw-Client':'1'};
    const post=(route,data)=>fetch(url+route,{headers,method:'POST',body:JSON.stringify(data),signal:AbortSignal.timeout(10000)});
    for(let i=0;i<100;i++){
      if(await fetch(url+'/healthz').then(r=>r.ok,()=>false))break;
      await sleep(100);
    }
    const reply=await post('/api/auth/login',{password});
    assert.ok(reply.ok);
    headers.Cookie=reply.headers.get('set-cookie').split(';')[0];
    const rpc=async(method,...args)=>{
      const res=await post('/api/rpc/'+method,args);
      assert.ok(res.ok,method+' failed: '+res.status);
      return (await res.json()).result;
    };
    await check(rpc,step);
    const exported=await rpc('exportSessionsData');
    assert.equal(exported.filename,'winshaw-sessions.json');
    assert.ok(!exported.content.includes(password));
    assert.ok((await rpc('exportSSHKeyData',key.id)).content===privateKey,'Web must unlock the original key');
  } finally { docker('stop',id); }
}

const mode=process.argv[2];
assert.ok(mode==='mac'||mode==='docker','Specify mac or docker');
const data=mode==='mac' ? await mkdtemp(path.join(tmpdir(),'winshaw-upgrade-')) : docker('volume','create');
try {
  for(const [step,release] of [old,version,old].entries()){
    await (mode==='mac'?mac:container)(data,release,step);
    console.log('PASS',mode,release,['seed','upgrade','rollback'][step]);
  }
} finally {
  if(mode==='mac') await rm(data,{recursive:true,force:true});
  else docker('volume','rm',data);
}
