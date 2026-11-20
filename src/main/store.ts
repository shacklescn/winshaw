import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppState, Bookmark, Credentials, ExportSessionSelection, ImportResult, Session, Settings, Snippet, TunnelRule } from '../shared/types';
import { normalizeRemoteSystem, type RemoteSystem } from '../shared/remote-system';

interface SecretCodec { encrypt(text: string): Promise<Buffer>; decrypt(buffer: Buffer): Promise<string> }
const cleanString = (v: unknown, max = 1024) => typeof v === 'string' && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,128}$/.test(v) && !['__proto__','constructor','prototype'].includes(v);
const integer = (v: unknown, min: number, max: number) => Number.isInteger(v) && Number(v) >= min && Number(v) <= max;
function normalizeGroupName(input: unknown): string {
  if(typeof input!=='string'||/[\x00-\x1f\x7f]/.test(input))throw new Error('分组名称无效');
  const name=input.trim();
  if(!name||name.length>120)throw new Error('分组名称须为 1–120 个字符');
  return name;
}
function normalizeGroups(input: unknown): string[] {
  if(!Array.isArray(input))throw new Error('分组列表无效');
  return [...new Set(input.map(normalizeGroupName))];
}
const mergeGroups=(groups:string[],sessions:Session[])=>[...new Set([...groups,...sessions.map(s=>s.group).filter(Boolean)])];

export function normalizeSession(input: unknown): Session {
  if (!input || typeof input !== 'object') throw new Error('无效的会话配置');
  const s = input as Record<string, unknown>;
  if (!cleanString(s.name, 120) || !String(s.name).trim()) throw new Error('请输入会话名称');
  if (!cleanString(s.host, 253) || !String(s.host).trim() || /[\s/\\]/.test(String(s.host))) throw new Error('主机地址无效');
  if (!integer(s.port, 1, 65535)) throw new Error('端口必须为 1–65535');
  if (!cleanString(s.username, 256) || !String(s.username).trim()) throw new Error('请输入用户名');
  if (!['password','key','agent'].includes(String(s.auth))) throw new Error('认证方式无效');
  if (s.id !== undefined && !identifier(s.id)) throw new Error('会话 ID 无效');
  if (s.jumpSessionId !== undefined && s.jumpSessionId !== '' && !identifier(s.jumpSessionId)) throw new Error('跳板会话无效');
  if (s.savedKeyId !== undefined && s.savedKeyId !== '' && !identifier(s.savedKeyId)) throw new Error('已保存的 Key 引用无效');
  if (s.privateKeyPath !== undefined && !cleanString(s.privateKeyPath, 4096)) throw new Error('私钥路径无效');
  if (s.remotePath !== undefined && !cleanString(s.remotePath, 4096)) throw new Error('远端路径无效');
  const tunnels: TunnelRule[] = Array.isArray(s.tunnels) ? s.tunnels.map((t: any) => {
    if (!t || !['local','remote'].includes(t.kind) || !integer(t.bindPort, 1, 65535) || !integer(t.targetPort,1,65535)
      || !cleanString(t.targetHost,253) || !t.targetHost.trim() || /[\s/\\]/.test(t.targetHost)) throw new Error('端口转发规则无效');
    return { id: identifier(t.id) ? t.id : randomUUID(), kind:t.kind, bindPort:t.bindPort, targetHost:t.targetHost.trim(), targetPort:t.targetPort };
  }) : [];
  if (tunnels.length > 32) throw new Error('转发规则数量超限');
  const id = identifier(s.id) ? s.id : randomUUID();
  const jumpSessionId = s.jumpSessionId ? String(s.jumpSessionId) : undefined;
  const savedKeyId = s.auth === 'key' && s.savedKeyId ? String(s.savedKeyId) : undefined;
  if (savedKeyId && s.privateKeyPath) throw new Error('请选择文件路径或已保存的 Key，不能同时指定');
  if (jumpSessionId === id) throw new Error('跳板不能引用自身');
  return {
    id, name:String(s.name).trim(),group:cleanString(s.group,120)?String(s.group).trim():'默认分组',
    host:String(s.host).trim(),port:Number(s.port),username:String(s.username).trim(),auth:s.auth as Session['auth'],
    privateKeyPath:s.privateKeyPath ? String(s.privateKeyPath) : undefined,savedKeyId,
    favorite:s.favorite === true,color:typeof s.color==='string' && /^#[0-9a-f]{6}$/i.test(s.color)?s.color:'#63d6b3',
    tags:Array.isArray(s.tags)?s.tags.filter((t):t is string=>cleanString(t,60)).slice(0,20):[],
    keepalive:integer(s.keepalive,0,3600)?Number(s.keepalive):30,
    remotePath:typeof s.remotePath==='string' && s.remotePath?s.remotePath:'.',jumpSessionId,tunnels,
    lastConnected:typeof s.lastConnected==='number' && Number.isFinite(s.lastConnected)?s.lastConnected:undefined,
    remoteSystem:normalizeRemoteSystem(s.remoteSystem)
  };
}

export function parseOpenSSH(text: string): ImportResult {
  const warnings: string[]=[]; const blocks:{names:string[];props:Record<string,string>}[]=[];
  let current:typeof blocks[number]|undefined;
  for (const raw of text.split(/\r?\n/)) {
    const tokens=raw.match(/"(?:[^"\\]|\\.)*"|'[^']*'|[^\s=]+/g);
    if (!tokens?.length || tokens[0].startsWith('#')) continue;
    const key=tokens.shift()!; const lower=key.toLowerCase();
    const values:string[]=[];
    for (const t of tokens) {if(t.startsWith('#'))break;values.push(t.replace(/^(['"])(.*)\1$/,'$2'));}
    if (lower==='host') {current={names:values,props:{}};blocks.push(current);continue;}
    if (lower==='match') {current=undefined;warnings.push('已跳过 Match 条件段');continue;}
    if (!['hostname','user','port','identityfile','serveraliveinterval'].includes(lower)) {warnings.push(`未导入 ${key}（不会执行配置中的命令）`);continue;}
    if (current && current.props[lower]===undefined) current.props[lower]=values.join(' ');
  }
  const sessions:Session[]=[];
  for (const {names,props} of blocks) for (const name of names) {
    if (/[*!?]/.test(name)) {warnings.push(`已跳过模式 Host ${name}`);continue;}
    let privateKeyPath:string|undefined=props.identityfile;
    if (privateKeyPath?.includes('%')) {warnings.push(`Host ${name} 的 IdentityFile 包含未支持的变量`);privateKeyPath=undefined;}
    if (privateKeyPath?.startsWith('~/')) privateKeyPath=join(homedir(),privateKeyPath.slice(2));
    sessions.push(normalizeSession({name,group:'SSH Config',host:props.hostname||name,port:props.port?Number(props.port):22,
      username:props.user||userInfo().username,auth:privateKeyPath?'key':'agent',privateKeyPath,
      keepalive:props.serveraliveinterval?Number(props.serveraliveinterval):30,tunnels:[]}));
  }
  return {sessions,warnings:[...new Set(warnings)]};
}

export class Store {
  private state: AppState;
  private encrypted: Record<string,string>={};
  private secrets = new Map<string,Credentials>();
  private hosts: Record<string,string>={};
  constructor(private directory:string,private codec?:SecretCodec) {
    mkdirSync(directory,{recursive:true,mode:0o700});
    this.state={version:1,sessions:[],groups:[],snippets:[{id:randomUUID(),name:'系统状态',command:'uptime'},{id:randomUUID(),name:'磁盘空间',command:'df -h'}],bookmarks:[],
      settings:{theme:'light',fontSize:13,localPath:homedir(),showHidden:false,terminalWheelSendsArrows:false}};
    const persisted=this.load('state.json');
    if(persisted){
      if(persisted.version!==1 || !Array.isArray(persisted.sessions)) throw new Error('配置版本无效或文件损坏，请备份配置目录后修复');
      this.state.sessions=persisted.sessions.map(normalizeSession);
      this.state.settings=this.normalizeSettings(persisted.settings||{});
      if(Array.isArray(persisted.snippets)) this.state.snippets=this.normalizeSnippets(persisted.snippets);
      if(Array.isArray(persisted.bookmarks)) this.state.bookmarks=this.normalizeBookmarks(persisted.bookmarks);
      this.state.groups=mergeGroups(persisted.groups===undefined?[]:normalizeGroups(persisted.groups),this.state.sessions);
      if(JSON.stringify(persisted.groups)!==JSON.stringify(this.state.groups))this.persist();
    }
    const encrypted=this.load('secrets.json');
    if(encrypted && typeof encrypted==='object') for(const [k,v]of Object.entries(encrypted)) if(identifier(k)&&typeof v==='string') this.encrypted[k]=v;
    const hosts=this.load('hosts.json');
    if(hosts && typeof hosts==='object') for(const [k,v]of Object.entries(hosts)) if(cleanString(k,512)&&typeof v==='string'&&/^SHA256:[A-Za-z0-9+/]+$/.test(v)) this.hosts[k]=v;
  }
  private load(name:string):any {const path=join(this.directory,name);if(!existsSync(path))return null;try{return JSON.parse(readFileSync(path,'utf8'));}catch{throw new Error(`${name} 已损坏，请从备份恢复`);}}
  private atomic(name:string,value:unknown){const path=join(this.directory,name);const temp=`${path}.${randomUUID()}.tmp`;writeFileSync(temp,JSON.stringify(value,null,2),{mode:0o600});renameSync(temp,path);}
  private persist(){this.atomic('state.json',this.state);}
  private commit(state:AppState){this.atomic('state.json',state);this.state=state;}
  read():AppState {const state=structuredClone(this.state);for(const s of state.sessions)s.hasSavedSecret=!!this.encrypted[s.id];return state;}
  findSession(id:string){return this.read().sessions.find(s=>s.id===id);}
  saveSession(input:unknown):Session {
    if(input&&typeof input==='object'){
      const supplied=input as Record<string,unknown>;
      if(supplied.group!==undefined){
        if(typeof supplied.group!=='string'||/[\x00-\x1f\x7f]/.test(supplied.group))throw new Error('分组名称无效');
        const group=supplied.group.trim();
        if(group.length>120)throw new Error('分组名称不能超过 120 个字符');
        input={...supplied,group};
      }
    }
    const session=normalizeSession(input),previous=this.state.sessions.find(s=>s.id===session.id);
    session.remoteSystem=previous?.host===session.host&&previous.port===session.port?previous.remoteSystem:undefined;
    const all=this.state.sessions.filter(s=>s.id!==session.id).concat(session);
    if(session.jumpSessionId){const jump=all.find(s=>s.id===session.jumpSessionId);if(!jump)throw new Error('跳板会话不存在');if(jump.jumpSessionId)throw new Error('首版仅支持单级跳板');}
    if(all.some(s=>s.jumpSessionId===session.id) && session.jumpSessionId) throw new Error('首版不支持多级或循环跳板');
    this.commit({...this.state,sessions:all,groups:mergeGroups(this.state.groups,all)});return this.findSession(session.id)!;
  }
  createGroup(input:string):AppState {
    const name=normalizeGroupName(input);
    if(this.state.groups.includes(name))throw new Error('该分组已存在');
    this.commit({...this.state,groups:[...this.state.groups,name]});return this.read();
  }
  renameGroup(input:string,nextInput:string):AppState {
    const name=normalizeGroupName(input),nextName=normalizeGroupName(nextInput);
    if(!this.state.groups.includes(name))throw new Error('分组不存在');
    if(this.state.groups.includes(nextName))throw new Error('该分组已存在');
    this.commit({...this.state,groups:this.state.groups.map(group=>group===name?nextName:group),
      sessions:this.state.sessions.map(session=>session.group===name?{...session,group:nextName}:session)});return this.read();
  }
  deleteGroup(input:string):AppState {
    const name=normalizeGroupName(input);
    if(!this.state.groups.includes(name))throw new Error('分组不存在');
    this.commit({...this.state,groups:this.state.groups.filter(group=>group!==name),
      sessions:this.state.sessions.map(session=>session.group===name?{...session,group:''}:session)});return this.read();
  }
  deleteSession(id:string){
    this.state.sessions=this.state.sessions.filter(s=>s.id!==id);
    for(const s of this.state.sessions)if(s.jumpSessionId===id)delete s.jumpSessionId;
    delete this.encrypted[id];this.secrets.delete(id);this.atomic('secrets.json',this.encrypted);this.persist();
  }
  markConnected(id:string){const s=this.state.sessions.find(s=>s.id===id);if(s){s.lastConnected=Date.now();this.persist();}}
  rememberRemoteSystem(target:Session,input:RemoteSystem):boolean {
    const system=normalizeRemoteSystem(input),current=this.state.sessions.find(s=>s.id===target.id);
    if(!system||!current||current.host!==target.host||current.port!==target.port)return false;
    if(current.remoteSystem?.family===system.family&&current.remoteSystem.distribution===system.distribution)return false;
    this.commit({...this.state,sessions:this.state.sessions.map(s=>s.id===target.id?{...s,remoteSystem:system}:s)});
    return true;
  }
  private normalizeSettings(input:Partial<Settings>):Settings {
    const defaults=this.state.settings;
    return {theme:input.theme==='light'?'light':input.theme==='dark'?'dark':defaults.theme,
      fontSize:integer(input.fontSize,10,28)?input.fontSize!:defaults.fontSize,
      localPath:cleanString(input.localPath,4096)&&input.localPath?input.localPath:defaults.localPath,
      showHidden:typeof input.showHidden==='boolean'?input.showHidden:defaults.showHidden,
      terminalWheelSendsArrows:typeof input.terminalWheelSendsArrows==='boolean'?input.terminalWheelSendsArrows:defaults.terminalWheelSendsArrows};
  }
  saveSettings(input:Partial<Settings>){this.commit({...this.state,settings:this.normalizeSettings(input)});return this.read();}
  private normalizeSnippets(input:Snippet[]):Snippet[]{
    if(input.length>500)throw new Error('快捷命令数量超限');
    return input.map(s=>{if(!cleanString(s.name,120)||typeof s.command!=='string'||s.command.length>65536||s.command.includes('\0'))throw new Error('快捷命令无效');return {id:identifier(s.id)?s.id:randomUUID(),name:s.name,command:s.command};});
  }
  saveSnippets(input:Snippet[]){if(!Array.isArray(input))throw new Error('快捷命令无效');this.state.snippets=this.normalizeSnippets(input);this.persist();return this.read();}
  private normalizeBookmarks(input:Bookmark[]):Bookmark[]{
    if(input.length>500)throw new Error('书签数量超限');
    return input.map(b=>{if(!cleanString(b.name,120)||!cleanString(b.path,4096)||!['local','remote'].includes(b.side))throw new Error('路径书签无效');return {id:identifier(b.id)?b.id:randomUUID(),name:b.name,path:b.path,side:b.side,sessionId:identifier(b.sessionId)?b.sessionId:undefined};});
  }
  saveBookmarks(input:Bookmark[]){if(!Array.isArray(input))throw new Error('书签无效');this.state.bookmarks=this.normalizeBookmarks(input);this.persist();return this.read();}
  importSessions(text:string,format:'json'|'openssh'):ImportResult {
    if(text.length>10*1024*1024)throw new Error('导入文件过大');
    let result:ImportResult;let groups:string[]=[];
    if(format==='openssh')result=parseOpenSSH(text);
    else {const data=JSON.parse(text);const items=Array.isArray(data)?data:data?.sessions;if(!Array.isArray(items)||items.length>5000)throw new Error('无效的会话文件');
      if(!Array.isArray(data)&&data.groups!==undefined)groups=normalizeGroups(data.groups);
      result={sessions:items.map(normalizeSession),warnings:[]};}
    const ids=new Map<string,string>();for(const s of result.sessions){if(ids.has(s.id))throw new Error('导入文件包含重复会话 ID');ids.set(s.id,randomUUID());}
    result.sessions=result.sessions.map(s=>{
      const {savedKeyId,remoteSystem,...session}=s;
      if(savedKeyId)result.warnings.push(`会话「${s.name}」使用本机保存的 Key，导入后请重新选择 Key。`);
      return {...session,id:ids.get(s.id)!,jumpSessionId:s.jumpSessionId?ids.get(s.jumpSessionId):undefined};
    });
    for(const s of result.sessions)if(s.jumpSessionId){const jump=result.sessions.find(j=>j.id===s.jumpSessionId);if(jump?.jumpSessionId)throw new Error('导入文件包含多级或循环跳板');}
    const sessions=[...this.state.sessions,...result.sessions];
    this.commit({...this.state,sessions,groups:mergeGroups([...this.state.groups,...groups],sessions)});return result;
  }
  exportSessions(selection?: ExportSessionSelection): string {
    let { sessions, groups } = this.state;
    if (selection !== undefined) {
      if (!selection || !Array.isArray(selection.sessionIds) || !Array.isArray(selection.groups) ||
          (selection.omitUnselectedJumpLinks !== undefined && typeof selection.omitUnselectedJumpLinks !== 'boolean')) {
        throw new Error('导出选择无效。');
      }
      const sessionIds = new Set(selection.sessionIds);
      const selectedGroups = new Set(selection.groups);
      if (!sessionIds.size && !selectedGroups.size) throw new Error('请选择要导出的会话或分组。');
      const currentGroups = new Set(groups);
      for (const group of selectedGroups) {
        if (!currentGroups.has(group)) throw new Error('所选分组已更改，请重新选择。');
      }
      sessions = sessions.filter(session => sessionIds.has(session.id));
      if (sessions.length !== sessionIds.size) throw new Error('所选会话已更改，请重新选择。');
      sessions = sessions.map(session => {
        if (session.group) selectedGroups.add(session.group);
        if (!session.jumpSessionId || sessionIds.has(session.jumpSessionId)) return session;
        if (!selection.omitUnselectedJumpLinks) {
          const jump = this.state.sessions.find(item => item.id === session.jumpSessionId);
          throw new Error(`「${session.name}」使用了未选择的跳板「${jump?.name ?? session.jumpSessionId}」。请选中跳板或确认移除导出副本中的引用。`);
        }
        return { ...session, jumpSessionId: undefined };
      });
      groups = groups.filter(group => selectedGroups.has(group));
    }
    return JSON.stringify({ version: 1, sessions, groups }, null, 2);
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
  trustHost(key:string,fingerprint:string){if(!cleanString(key,512)||!/^SHA256:[A-Za-z0-9+/]+$/.test(fingerprint))throw new Error('主机指纹无效');const next={...this.hosts,[key]:fingerprint};this.atomic('hosts.json',next);this.hosts=next;}
  forgetHost(key:string){delete this.hosts[key];this.atomic('hosts.json',this.hosts);}
}
