import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppState, Bookmark, Credentials, ExportSessionSelection, ImportResult, Session, Settings, Snippet } from '../shared/types';
import { core, type ProfileChange } from './core';
import type { RemoteSystem } from '../shared/remote-system';

interface SecretCodec { encrypt(text: string): Promise<Buffer>; decrypt(buffer: Buffer): Promise<string> }
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,128}$/.test(v) && !['__proto__','constructor','prototype'].includes(v);

export const normalizeSession = (input:unknown) => core<Session>('normalizeSession', input);
const importSource = (text:string) => ({text, home:homedir(), username:userInfo().username});
export const parseOpenSSH = (text:string) => core<ImportResult>('parseOpenSSH',importSource(text));

export class Store {
  private state: AppState;
  private encrypted: Record<string,string>={};
  private secrets = new Map<string,Credentials>();
  private hosts: Record<string,string>={};
  constructor(private directory:string,private codec?:SecretCodec) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    const persisted=this.load('state.json');
    this.state=core<AppState>('load',{data:persisted,home:homedir()});
    if(persisted && JSON.stringify(persisted.groups)!==JSON.stringify(this.state.groups)) this.persist();
    const encrypted=this.load('secrets.json');
    if(encrypted && typeof encrypted==='object') for(const [k,v]of Object.entries(encrypted)) if(identifier(k)&&typeof v==='string') this.encrypted[k]=v;
    this.hosts=core('loadHosts',this.load('hosts.json'));
  }
  private load(name:string):any {const path=join(this.directory,name);if(!existsSync(path))return null;try{return JSON.parse(readFileSync(path,'utf8'));}catch{throw new Error(`${name} 已损坏，请从备份恢复`);}}
  private atomic(name:string,value:unknown){const path=join(this.directory,name);const temp=`${path}.${randomUUID()}.tmp`;writeFileSync(temp,JSON.stringify(value,null,2),{mode:0o600});renameSync(temp,path);}
  private persist(){this.atomic('state.json',this.state);}
  private commit(state:AppState){this.atomic('state.json',state);this.state=state;}
  read():AppState {const state=structuredClone(this.state);for(const s of state.sessions)s.hasSavedSecret=!!this.encrypted[s.id];return state;}
  findSession(id:string){return this.read().sessions.find(s=>s.id===id);}
  private update(method:ProfileChange,args:object):boolean {
    const next=core<AppState|null>(method,{state:this.state,...args});
    if(!next)return false;
    this.commit(next);
    return true;
  }
  saveSession(input:unknown):Session {
    this.update('saveSession',{input});
    return this.read().sessions.at(-1)!;
  }
  createGroup(name:string){this.update('createGroup',{name});return this.read();}
  renameGroup(name:string,next:string){this.update('renameGroup',{name,next});return this.read();}
  deleteGroup(name:string){this.update('deleteGroup',{name});return this.read();}
  deleteSession(id:string){
    this.update('deleteSession',{id});
    delete this.encrypted[id];this.secrets.delete(id);this.atomic('secrets.json',this.encrypted);
  }
  markConnected(id:string){this.update('markConnected',{id,now:Date.now()});}
  rememberRemoteSystem({id,host,port}:Session,input:RemoteSystem):boolean {
    return this.update('rememberRemoteSystem',{id,host,port,input});
  }
  saveSettings(input:Partial<Settings>){this.update('saveSettings',{input});return this.read();}
  saveSnippets(input:Snippet[]){this.update('saveSnippets',{input});return this.read();}
  saveBookmarks(input:Bookmark[]){this.update('saveBookmarks',{input});return this.read();}
  importSessions(text:string,format:'json'|'openssh'):ImportResult {
    const count=this.state.sessions.length;
    const {state,warnings}=core<{state:AppState;warnings:string[]}>('importSessions',{state:this.state,format,...importSource(text)});
    this.commit(state);
    return {sessions:structuredClone(state.sessions.slice(count)),warnings};
  }
  exportSessions(selection?:ExportSessionSelection):string{
    return JSON.stringify(core('exportSessions',{state:this.state,selection}),null,2);
  }
  async initializeSecrets(){
    if(!this.codec)return;
    for(const [id,encrypted]of Object.entries(this.encrypted)){
      try{const c=JSON.parse(await this.codec.decrypt(Buffer.from(encrypted,'base64')));if(typeof c.password==='string'||typeof c.passphrase==='string')this.secrets.set(id,{password:typeof c.password==='string'?c.password:undefined,passphrase:typeof c.passphrase==='string'?c.passphrase:undefined});}
      catch{ /* Unavailable keychain must not discard encrypted credentials. Prompt again when connecting. */ }
    }
  }
  async setCredentials(id:string,credentials:Credentials){
    if(!this.state.sessions.some(s=>s.id===id))throw new Error('会话不存在');
    if(!credentials.remember){delete this.encrypted[id];this.secrets.delete(id);this.atomic('secrets.json',this.encrypted);return;}
    if(!this.codec)throw new Error('系统安全存储不可用，不能保存密码');
    const clean={password:credentials.password,passphrase:credentials.passphrase};
    if((clean.password?.length||0)>65536||(clean.passphrase?.length||0)>65536)throw new Error('凭据过长');
    this.encrypted[id]=(await this.codec.encrypt(JSON.stringify(clean))).toString('base64');this.secrets.set(id,clean);this.atomic('secrets.json',this.encrypted);
  }
  getCredentials(id:string){const c=this.secrets.get(id);return c?{...c}:undefined;}
  knownHosts(){return {...this.hosts};}
  trustHost(key:string,fingerprint:string){
    const next=core<Record<string,string>>('trustHost',{hosts:this.hosts,key,fingerprint});
    this.atomic('hosts.json',next);this.hosts=next;
  }
  forgetHost(key:string){delete this.hosts[key];this.atomic('hosts.json',this.hosts);}
}
