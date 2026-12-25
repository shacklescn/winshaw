import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileService } from '../src/main/files';
import { TransferService } from '../src/main/transfers';
import { SSHService } from '../src/main/ssh';
import { Readable } from 'node:stream';
import type { AppEvent, TransferTask, Session } from '../src/shared/types';
import ssh2 from 'ssh2';
import { startTestServer } from './helpers/ssh-server';

const local = (file: string) => ({ side: 'local' as const, path: file });
async function fixture(t: { after: (fn: () => Promise<void> | void) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'winshaw-transfer-'));
  const files = new FileService(async () => { throw new Error('Unexpected remote access'); });
  const events: TransferTask[] = [];
  const queue = new TransferService(files, event => { if (event.type === 'transfer') events.push(event.task); });
  t.after(() => queue.dispose());
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, files, queue, events };
}
async function until(predicate: () => boolean, label: string, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) { if (Date.now() >= deadline) assert.fail(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 5)); }
}
async function finished(queue: TransferService) {
  await until(() => queue.list().every(t => !['queued', 'running'].includes(t.status)), 'queue completion');
}

test('recursive transfers copy exact contents and empty directories, skip symlinks', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'destination');
  await mkdir(path.join(source, '空 目录'), { recursive: true });
  await writeFile(path.join(source, '中文.bin'), Buffer.from(Array.from({ length: 90000 }, (_, i) => i % 256)));
  await symlink(source, path.join(source, 'loop'));
  await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'skip' });
  await finished(queue);
  assert.deepEqual(await readFile(path.join(destination, '中文.bin')), await readFile(path.join(source, '中文.bin')));
  assert.ok(queue.list().some(task => task.name === '空 目录' && task.status === 'completed'));
  assert.ok(queue.list().some(task => task.name === 'loop' && task.status === 'skipped' && task.error?.includes('symlink')));
  assert.ok(queue.list().every(task => ['completed', 'skipped'].includes(task.status)));
});

test('conflicts skip by default; overwrite and rename are explicit and preserve integrity', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'file.txt');
  await writeFile(source, 'new'); await writeFile(destination, 'old');
  await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'skip' });
  await finished(queue); assert.equal(await readFile(destination, 'utf8'), 'old');
  assert.equal(queue.list()[0].status, 'skipped');
  await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'rename' });
  await finished(queue);
  const renamed = queue.list().find(t => t.conflict === 'rename')!;
  assert.notEqual(renamed.destination.path, destination); assert.equal(await readFile(renamed.destination.path, 'utf8'), 'new');
  await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'overwrite' });
  await finished(queue); assert.equal(await readFile(destination, 'utf8'), 'new');
});

test('queue limits work to two running jobs and cancellation never reports complete', async t => {
  const { root, queue, events } = await fixture(t);
  const source = path.join(root, 'source'); await writeFile(source, Buffer.alloc(12 * 1024 * 1024, 11));
  const tasks = await Promise.all(Array.from({ length: 5 }, (_, n) => queue.enqueue({ source: local(source), destination: local(path.join(root, `dest${n}`)), conflict: 'skip' })));
  await queue.control(tasks[4][0].id, 'cancel');
  await finished(queue);
  const statuses = new Map<string, string>(); let peak = 0;
  for (const task of events) { statuses.set(task.id, task.status); peak = Math.max(peak, [...statuses.values()].filter(s => s === 'running').length); }
  assert.equal(peak, 2);
  assert.equal(queue.list().find(t => t.id === tasks[4][0].id)?.status, 'cancelled');
});

test('pause closes streams and resumes only its tracked partial destination', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 37));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'skip' });
  await until(() => (queue.list().find(t => t.id === task.id)?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'pause');
  const paused = queue.list().find(t => t.id === task.id)!;
  assert.equal(paused.status, 'paused'); assert.ok(paused.transferred > 0 && paused.transferred < paused.total);
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list().find(t => t.id === task.id)?.status, 'completed');
  assert.deepEqual(await readFile(source), await readFile(destination));
});

test('resume rejects source changes and retry performs a full new transfer', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 17));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'overwrite' });
  await until(() => (queue.list().find(t => t.id === task.id)?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'pause'); await writeFile(source, Buffer.from('new source'));
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list().find(t => t.id === task.id)?.status, 'failed');
  assert.match(queue.list().find(t => t.id === task.id)?.error ?? '', /source.*chang|源.*变/i);
  await queue.control(task.id, 'retry'); await finished(queue);
  assert.equal(queue.list().find(t => t.id === task.id)?.status, 'completed');
  assert.equal(await readFile(destination, 'utf8'), 'new source');
});

test('missing source fails without emitting false completion', async t => {
  const { root, queue } = await fixture(t);
  await assert.rejects(queue.enqueue({ source: local(path.join(root, 'missing')), destination: local(path.join(root, 'dest')), conflict: 'skip' }));
  assert.equal(queue.hasActive(), false);
});

test('loopback SFTP recursively uploads and downloads exact binary contents', async t => {
  const { root } = await fixture(t);
  const server = await startTestServer();
  const client = new ssh2.Client(); client.on('error', () => {});
  t.after(async () => { client.end(); await server.close(); });
  await new Promise<void>((resolve, reject) => { client.once('ready', resolve); client.once('error', reject); client.connect({ host: server.host, port: server.port, username: server.username, password: server.password }); });
  const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  const files = new FileService(async () => sftp);
  const queue = new TransferService(files, () => {}); t.after(() => queue.dispose());
  const remote = (name: string) => ({ side: 'remote' as const, path: name, connectionId: 'fixture' });
  const source = path.join(root, 'source'); await mkdir(path.join(source, '空 目录'), { recursive: true });
  const data = Buffer.from(Array.from({ length: 170000 }, (_, i) => i % 251));
  await writeFile(path.join(source, '中文 空格.bin'), data);
  await queue.enqueue({ source: local(source), destination: remote('/upload'), conflict: 'skip' }); await finished(queue);
  assert.ok(queue.list().every(t => t.status === 'completed'), JSON.stringify(queue.list()));
  assert.deepEqual(await readFile(path.join(server.root, 'upload', '中文 空格.bin')), data);
  await queue.enqueue({ source: remote('/upload'), destination: local(path.join(root, 'download')), conflict: 'skip' }); await finished(queue);
  assert.ok(queue.list().every(t => t.status === 'completed'), JSON.stringify(queue.list()));
  assert.deepEqual(await readFile(path.join(root, 'download', '中文 空格.bin')), data);
});

test('changing a paused destination rejects resume without overwriting external bytes', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 17));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'overwrite' });
  await until(() => (queue.list().find(t => t.id === task.id)?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'pause'); await writeFile(destination, 'external bytes');
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list().find(t => t.id === task.id)?.status, 'failed');
  assert.match(queue.list().find(t => t.id === task.id)?.error ?? '', /destination changed/i);
  assert.equal((await readFile(destination)).byteLength, Buffer.byteLength('external bytes'));
  assert.equal(await readFile(destination, 'utf8'), 'external bytes');
});

test('removing a paused directory cancels all queued descendants', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); await mkdir(source); await writeFile(path.join(source, 'child'), 'data');
  const tasks = await queue.enqueue({ source: local(source), destination: local(path.join(root, 'destination')), conflict: 'skip' });
  await queue.control(tasks[0].id, 'pause');
  await queue.control(tasks[0].id, 'remove');
  await finished(queue);
  assert.ok(queue.list().every(t => t.status === 'cancelled' || t.status === 'failed'));
});

test('overwrite refuses aliases of the source and preserves the original file', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); await writeFile(source, 'do not truncate');
  const alias = path.join(root, 'hardlink'); await link(source, alias);
  await queue.enqueue({ source: local(source), destination: local(alias), conflict: 'overwrite' }); await finished(queue);
  assert.equal(await readFile(source, 'utf8'), 'do not truncate');
  assert.equal(queue.list()[0].status, 'failed');
  assert.match(queue.list()[0].error ?? '', /identical|same file/i);
});

test('retry with rename policy preserves an externally changed partial destination', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'); const destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 17));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'rename' });
  await until(() => (queue.list().find(t => t.id === task.id)?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'cancel'); await writeFile(destination, 'external bytes');
  await queue.control(task.id, 'retry'); await finished(queue);
  assert.equal(await readFile(destination, 'utf8'), 'external bytes');
  const retried = queue.list().find(t => t.id === task.id)!;
  assert.equal(retried.status, 'completed'); assert.notEqual(retried.destination.path, destination);
  assert.deepEqual(await readFile(retried.destination.path), await readFile(source));
});

test('SFTP upload pause and resume closes handles and preserves binary integrity', async t => {
  const { root } = await fixture(t);
  const server = await startTestServer();
  const client = new ssh2.Client(); client.on('error', () => {});
  t.after(async () => { client.end(); await server.close(); });
  await new Promise<void>((resolve, reject) => { client.once('ready', resolve); client.once('error', reject); client.connect({ host: server.host, port: server.port, username: server.username, password: server.password }); });
  const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  const queue = new TransferService(new FileService(async () => sftp), () => {}); t.after(() => queue.dispose());
  const source = path.join(root, 'source'); await writeFile(source, Buffer.alloc(8 * 1024 * 1024, 73));
  const [task] = await queue.enqueue({ source: local(source), destination: { side: 'remote', path: '/partial.bin', connectionId: 'fixture' }, conflict: 'skip' });
  await until(() => (queue.list()[0]?.transferred ?? 0) > 0, 'remote upload progress');
  await queue.control(task.id, 'pause');
  assert.equal(queue.list()[0].status, 'paused'); assert.ok(queue.list()[0].transferred < task.total);
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list()[0].status, 'completed', queue.list()[0].error ?? 'SFTP transfer should complete');
  assert.deepEqual(await readFile(path.join(server.root, 'partial.bin')), await readFile(source));
});

test('lost SSH connection fails active and queued tasks and never emits false completion', async t => {
  const { root } = await fixture(t);
  const server = await startTestServer();
  const client = new ssh2.Client(); client.on('error', () => {});
  t.after(async () => { client.end(); await server.close(); });
  await new Promise<void>((resolve, reject) => { client.once('ready', resolve); client.once('error', reject); client.connect({ host: server.host, port: server.port, username: server.username, password: server.password }); });
  const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  let disconnected = false;
  const events: TransferTask[] = [];
  const queue = new TransferService(new FileService(async () => sftp), event => {
    if (event.type !== 'transfer') return;
    events.push(event.task);
    if (!disconnected && event.task.transferred > 0) {
      disconnected = true; client.destroy(); queue.failConnection('fixture');
    }
  }); t.after(() => queue.dispose());
  const source = path.join(root, 'source'); await writeFile(source, Buffer.alloc(8 * 1024 * 1024, 73));
  await Promise.all(Array.from({ length: 4 }, (_, index) => queue.enqueue({ source: local(source), destination: { side: 'remote', path: `/lost${index}.bin`, connectionId: 'fixture' }, conflict: 'skip' })));
  await finished(queue);
  assert.equal(disconnected, true);
  assert.ok(queue.list().every(t => t.status === 'failed'), JSON.stringify(queue.list()));
  assert.equal(queue.hasActive(), false);
  assert.equal(events.some(t => t.status === 'completed'), false);
  // Let stream pipeline cleanup settle and surface any unhandled rejection.
  await new Promise(resolve => setTimeout(resolve, 30));
});

test('overwrite jobs serialize the same normalized destination and preserve complete source bytes', async t => {
  const { root, queue, events } = await fixture(t);
  const first = path.join(root, 'first'), second = path.join(root, 'second'), destination = path.join(root, 'destination');
  const firstBytes = Buffer.alloc(16 * 1024 * 1024, 21), secondBytes = Buffer.alloc(16 * 1024 * 1024, 87);
  await Promise.all([writeFile(first, firstBytes), writeFile(second, secondBytes), writeFile(destination, 'existing')]);
  await Promise.all([
    queue.enqueue({ source: local(first), destination: local(destination), conflict: 'overwrite' }),
    queue.enqueue({ source: local(second), destination: local(path.join(root, 'unused', '..', 'destination')), conflict: 'overwrite' }),
  ]);
  await finished(queue);
  const states = new Map<string, string>(); let peak = 0;
  for (const event of events) { states.set(event.id, event.status); peak = Math.max(peak, [...states.values()].filter(status => status === 'running').length); }
  assert.equal(peak, 1, 'two jobs must never write the same destination concurrently');
  assert.ok(queue.list().every(task => task.status === 'completed'));
  // Whichever enqueue wins, the final target is exactly one complete source.
  const output = await readFile(destination);
  assert.ok(output.equals(firstBytes) || output.equals(secondBytes), 'destination has mixed content');
});

test('two SSH tabs to the same server serialize destination writers and cannot overwrite their own source', async t => {
  const {root}=await fixture(t);const server=await startTestServer();t.after(()=>server.close());
  const ssh=new SSHService({emit:()=>{},confirmHost:async()=>true,promptAuth:async()=>null,resolveSession:()=>undefined,getCredentials:()=>undefined});t.after(()=>ssh.dispose());
  const session:Session={id:'parallel-server',name:'server',group:'test',host:server.host,port:server.port,username:server.username,auth:'password',favorite:false,color:'#63d6b3',tags:[],keepalive:30,remotePath:'.',tunnels:[]};
  const [left,right]=await Promise.all([ssh.connect(session,{password:server.password}),ssh.connect(session,{password:server.password})]);
  const files=new FileService(id=>ssh.getSFTP(id),id=>ssh.endpointIdentity(id));
  const original=files.readStream.bind(files);
  files.readStream=async(location,start=0)=>{const stream=await original(location,start);return Readable.from((async function*(){for await(const chunk of stream){await new Promise(r=>setTimeout(r,3));yield chunk;}})());};
  const events:AppEvent[]=[];const queue=new TransferService(files,e=>events.push(e));t.after(()=>queue.dispose());
  const first=path.join(root,'first'),second=path.join(root,'second');const a=Buffer.alloc(256*1024,65),b=Buffer.alloc(256*1024,66);
  await Promise.all([writeFile(first,a),writeFile(second,b),writeFile(path.join(server.root,'shared.bin'),'old')]);
  await Promise.all([
    queue.enqueue({source:local(first),destination:{side:'remote',connectionId:left.id,path:'/shared.bin'},conflict:'overwrite'}),
    queue.enqueue({source:local(second),destination:{side:'remote',connectionId:right.id,path:'/shared.bin'},conflict:'overwrite'})
  ]);await finished(queue);
  const states=new Map<string,string>();let peak=0;for(const e of events)if(e.type==='transfer'){states.set(e.task.id,e.task.status);peak=Math.max(peak,[...states.values()].filter(s=>s==='running').length);}
  assert.equal(peak,1,'separate SSH transports must share the same remote destination lock');
  assert.ok(queue.list().every(t=>t.status==='completed'),JSON.stringify(queue.list()));
  const bytes=await readFile(path.join(server.root,'shared.bin'));assert.ok(bytes.equals(a)||bytes.equals(b),'file contains mixed source bytes');
  await assert.rejects(queue.enqueue({source:{side:'remote',connectionId:left.id,path:'/shared.bin'},destination:{side:'remote',connectionId:right.id,path:'/shared.bin'},conflict:'overwrite'}),/identical|same file/);
  assert.deepEqual(await readFile(path.join(server.root,'shared.bin')),bytes);
});

test('removed transfer tasks publish removal so subscribed queues stay synchronized',async t=>{
  const {root,files}=await fixture(t);const events:AppEvent[]=[];const queue=new TransferService(files,e=>events.push(e));t.after(()=>queue.dispose());
  await writeFile(path.join(root,'source'),'contents');
  const [task]=await queue.enqueue({source:local(path.join(root,'source')),destination:local(path.join(root,'dest')),conflict:'skip'});await finished(queue);
  await queue.control(task.id,'remove');
  assert.equal(queue.list().length,0);assert.ok(events.some(e=>e.type==='transfer-removed'&&e.id===task.id));
});

test('directory destination reservations exclude independent descendant jobs', async t => {
  const { root, queue, events } = await fixture(t);
  const folder = path.join(root, 'folder'), extra = path.join(root, 'extra'), destination = path.join(root, 'destination');
  await mkdir(path.join(folder, 'nested'), { recursive: true });
  await writeFile(path.join(folder, 'own.bin'), Buffer.alloc(8 * 1024 * 1024, 53));
  await writeFile(extra, Buffer.alloc(8 * 1024 * 1024, 84));
  await Promise.all([
    queue.enqueue({ source: local(folder), destination: local(destination), conflict: 'overwrite' }),
    queue.enqueue({ source: local(extra), destination: local(path.join(destination, 'nested', 'extra.bin')), conflict: 'overwrite' }),
  ]);
  await finished(queue);
  const states = new Map<string, TransferTask>();
  for (const event of events) {
    states.set(event.id, event);
    const running = [...states.values()].filter(task => task.status === 'running');
    for (const left of running) for (const right of running) {
      if (left.id === right.id) continue;
      assert.equal(left.destination.path.startsWith(`${right.destination.path}/`), false, 'directory and descendant must not run concurrently');
    }
  }
  assert.ok(queue.list().every(task => task.status === 'completed'), JSON.stringify(queue.list()));
  assert.ok((await readFile(path.join(destination, 'nested', 'extra.bin'))).equals(await readFile(extra)));
});

test('resume rejection never claims external target metadata for skip-policy retry', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'), destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 17));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'skip' });
  await until(() => (queue.list()[0]?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'pause');
  const external = Buffer.from('external update must survive resume rejection and retry');
  await writeFile(destination, external);
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list()[0].status, 'failed');
  await queue.control(task.id, 'retry'); await finished(queue);
  assert.equal(queue.list()[0].status, 'skipped');
  assert.ok((await readFile(destination)).equals(external), 'retry must preserve external bytes');
});

test('resume rejection with rename policy retries to a new path and preserves external bytes', async t => {
  const { root, queue } = await fixture(t);
  const source = path.join(root, 'source'), destination = path.join(root, 'destination');
  await writeFile(source, Buffer.alloc(24 * 1024 * 1024, 17));
  const [task] = await queue.enqueue({ source: local(source), destination: local(destination), conflict: 'rename' });
  await until(() => (queue.list()[0]?.transferred ?? 0) > 0, 'copy progress');
  await queue.control(task.id, 'pause');
  const external = Buffer.from('external update must survive rename retry'); await writeFile(destination, external);
  await queue.control(task.id, 'resume'); await finished(queue);
  assert.equal(queue.list()[0].status, 'failed');
  await queue.control(task.id, 'retry'); await finished(queue);
  assert.equal(queue.list()[0].status, 'completed'); assert.notEqual(queue.list()[0].destination.path, destination);
  assert.ok((await readFile(destination)).equals(external), 'rename retry must preserve external bytes');
  assert.ok((await readFile(queue.list()[0].destination.path)).equals(await readFile(source)));
});

test('failed tasks rebind to a new live SSH connection without automatically retrying', async t => {
  const { root } = await fixture(t);
  const server = await startTestServer();
  const client = new ssh2.Client(); client.on('error', () => {});
  t.after(async () => { client.end(); await server.close(); });
  await new Promise<void>((resolve, reject) => { client.once('ready', resolve); client.once('error', reject); client.connect({ host: server.host, port: server.port, username: server.username, password: server.password }); });
  const sftp = await new Promise<ssh2.SFTPWrapper>((resolve, reject) => client.sftp((error, value) => error ? reject(error) : resolve(value)));
  const requestedIds: string[] = [];
  const queue = new TransferService(new FileService(async id => {
    requestedIds.push(id);
    if (id !== 'new-live-id') throw new Error('Old SSH connection is disconnected');
    return sftp;
  }), () => {}); t.after(() => queue.dispose());
  const source = path.join(root, 'source'); const bytes = Buffer.alloc(170000, 79); await writeFile(source, bytes);
  const [task] = await queue.enqueue({ source: local(source), destination: { side: 'remote', path: '/reconnected.bin', connectionId: 'old-id' }, conflict: 'overwrite' });
  await finished(queue); assert.equal(queue.list()[0].status, 'failed');
  await queue.rebindConnection('old-id', 'new-live-id');
  assert.equal(queue.list()[0].status, 'failed', 'rebind must wait for an explicit retry');
  assert.equal(queue.list()[0].destination.connectionId, 'new-live-id');
  await queue.control(task.id, 'retry'); await finished(queue);
  assert.equal(queue.list()[0].status, 'completed', queue.list()[0].error ?? 'retry failed');
  assert.ok(requestedIds.includes('new-live-id'));
  assert.deepEqual(await readFile(path.join(server.root, 'reconnected.bin')), bytes);
});

test('a multi-batch directory queue preserves ordering and delivers every file after a root rename', async t => {
  const {root,queue} = await fixture(t);
  const src = path.join(root,'source'), dest = path.join(root,'copy');
  await Promise.all([mkdir(src),mkdir(dest)]);
  const names = Array.from({length:70},(_,i)=>'测试-'+i+'.txt');
  await Promise.all(names.map(name=>writeFile(path.join(src,name),name)));
  await queue.enqueue({source:local(src),destination:local(dest),conflict:'rename'});
  await finished(queue);
  assert.equal(queue.list().length,names.length+1);
  assert.ok(queue.list().every(job=>job.status==='completed'));
  for(const name of names) assert.equal(await readFile(path.join(dest+' (1)',name),'utf8'),name);
});
