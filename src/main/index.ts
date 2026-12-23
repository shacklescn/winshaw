import {app,BrowserWindow,dialog,ipcMain,Menu,net,nativeTheme,protocol,safeStorage,shell} from 'electron';
import {mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import ssh2 from 'ssh2';
import {Store} from './store';
import {desktopZmodem} from './zmodem-desktop';
import {SSHService} from './ssh';
import {LocalShellService} from './local-shell';
import {FileService} from './files';
import {TransferService} from './transfers';
import {promptAuthentication} from './auth-dialog';
import {isTrustedRenderer} from './security';
import {AIStore} from './ai-store';
import {AIService} from './ai';
import {SSHKeyStore} from './key-store';
import {confirmHostKey} from './host-trust';
import type {AppEvent,Credentials,Session} from '../shared/types';

app.setName('winshaw');
if(process.env.WINSHAW_DATA_DIR)app.setPath('userData',process.env.WINSHAW_DATA_DIR);
protocol.registerSchemesAsPrivileged([{scheme:'winshaw',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
const development=process.env.WINSHAW_DEV==='1';
let window:BrowserWindow|null=null;
let store:Store,ssh:SSHService,local:LocalShellService,files:FileService,transfers:TransferService;
let aiStore:AIStore,ai:AIService,aiConfigError:string|undefined;
let keyStore:SSHKeyStore,keyStoreError:string|undefined;
let exitRequested=false,closeApproved=false,closePromptOpen=false;
const connectionIdentities=new Map<string,string>();
const emit=(event:AppEvent)=>{if(window&&!window.isDestroyed())window.webContents.send('winshaw:event',event);};
const changed=()=>{const state=store.read();emit({type:'state',state});return state;};
function savedKey(id:string){if(keyStoreError)throw new Error(keyStoreError);const key=keyStore.get(id);if(!key)throw new Error('引用的 SSH Key 不存在，请在会话中重新选择。');return key;}
function validateCredentials(value:unknown):Credentials|undefined{
  if(value===undefined||value===null)return undefined;
  if(typeof value!=='object')throw new Error('认证资料无效');
  const c=value as Credentials;
  if((c.password!==undefined&&(typeof c.password!=='string'||c.password.length>65536))||(c.passphrase!==undefined&&(typeof c.passphrase!=='string'||c.passphrase.length>65536)))throw new Error('认证资料无效');
  return {password:c.password,passphrase:c.passphrase,remember:c.remember===true};
}
async function prepareCredentials(session:Session,credentials:Credentials,label='连接'):Promise<Credentials>{
  const c={...credentials};
  if(session.auth==='password'&&c.password===undefined){
    const answer=await promptAuthentication(window!,{name:`${label} · ${session.name}`,instructions:`${session.username}@${session.host}:${session.port}`,prompts:[{prompt:'登录密码（仅本次使用）',echo:false}]});
    if(!answer)throw new Error('认证已取消');c.password=answer[0];
  }
  if(session.auth==='key'&&session.savedKeyId){
    const key=savedKey(session.savedKeyId);
    if(key.encrypted&&!key.hasSavedPassphrase&&c.passphrase===undefined){
      const answer=await promptAuthentication(window!,{name:`解锁 SSH Key · ${session.name}`,instructions:`${key.name}\n${key.fingerprint}`,prompts:[{prompt:'私钥口令（仅本次使用）',echo:false}]});
      if(!answer)throw new Error('认证已取消');c.passphrase=answer[0];
    }
  }else if(session.auth==='key'&&session.privateKeyPath&&!c.passphrase){
    const parsed=ssh2.utils.parseKey(await readFile(session.privateKeyPath));
    if(parsed instanceof Error&&/encrypted|passphrase/i.test(parsed.message)){
      const answer=await promptAuthentication(window!,{name:`解锁私钥 · ${session.name}`,instructions:session.privateKeyPath,prompts:[{prompt:'私钥口令',echo:false}]});
      if(!answer)throw new Error('认证已取消');c.passphrase=answer[0];
    }
  }
  return c;
}
function initializeServices(){
  ai=new AIService(aiStore);
  connectionIdentities.clear();
  const zmodem = desktopZmodem(() => window);
  ssh=new SSHService({
    zmodem,
    emit:event=>{if(event.type==='connection'&&['failed','disconnected','closing'].includes(event.connection.status))transfers?.failConnection(event.connection.id);emit(event);},
    resolveSession:id=>store.findSession(id),getCredentials:id=>store.getCredentials(id),
    resolveSavedKey:id=>{savedKey(id);return keyStore.resolve(id);},
    onRemoteSystem:(session,system)=>{if(store.rememberRemoteSystem(session,system))changed();},
    confirmHost:request=>confirmHostKey(store,request,options=>dialog.showMessageBox(window!,options)),
    promptAuth:prompt=>window?promptAuthentication(window,prompt):Promise.resolve(null)
  });
  local=new LocalShellService(emit, { zmodem });
  files=new FileService(id=>ssh.getSFTP(id),id=>ssh.endpointIdentity(id));transfers=new TransferService(files,emit);
}
function validSender(event:Electron.IpcMainInvokeEvent|Electron.IpcMainEvent){return !!window&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&isTrustedRenderer(event.senderFrame.url,development);}
function handle(method:string,callback:(...args:any[])=>any){ipcMain.handle(`winshaw:${method}`,async(event,...args)=>{if(!validSender(event))throw new Error('禁止未授权页面访问');return callback(...args);});}
function setupIPC(){
  const assertKeyStore=()=>{if(keyStoreError)throw new Error(keyStoreError);};
  handle('listSSHKeys',()=>{assertKeyStore();return keyStore.list();});
  handle('importSSHKey',input=>{assertKeyStore();return keyStore.import(input);});
  handle('renameSSHKey',(id:string,name:string)=>{assertKeyStore();return keyStore.rename(id,name);});
  handle('deleteSSHKey',(id:string)=>{assertKeyStore();return keyStore.remove(id,()=>{const used=store.read().sessions.filter(session=>session.savedKeyId===id);if(used.length)throw new Error(`该 Key 被 ${used.length} 个会话引用，请先在这些会话中更换 Key。`);});});
  handle('exportSSHKey',async(id:string)=>{const key=savedKey(id);const name=key.name.replace(/[\\/:\x00-\x1f\x7f]/g,'_');const result=await dialog.showSaveDialog(window!,{title:'导出 SSH 私钥（不包含另存的口令）',defaultPath:`${name}.key`});if(result.canceled||!result.filePath)return false;await keyStore.export(id,result.filePath);return true;});
  const assertAIConfig=()=>{if(aiConfigError)throw new Error(aiConfigError);};
  handle('aiConfig',()=>{assertAIConfig();return aiStore.read();});
  handle('saveAIConfig',async config=>{assertAIConfig();const saved=await aiStore.save(config);ai.dispose();ai=new AIService(aiStore);return saved;});
  handle('askAI',request=>{assertAIConfig();return ai.ask(request);});
  handle('cancelAI',id=>{if(typeof id==='string')ai.cancel(id);});
  handle('bootstrap',()=>({state:store.read(),home:homedir(),platform:process.platform,version:app.getVersion(),connections:[...ssh.list(),...local.list()],transfers:transfers.list()}));
  handle('saveSession',async(session:Session,credentials:unknown)=>{const c=validateCredentials(credentials);if(session?.auth==='key'&&session.savedKeyId)savedKey(session.savedKeyId);const saved=store.saveSession(session);if(c&&!saved.savedKeyId)await store.setCredentials(saved.id,c);ssh.syncSessionName(saved.id,saved.name);changed();return store.findSession(saved.id);});
  handle('deleteSession',(id:string)=>{store.deleteSession(id);changed();});
  handle('createGroup',(name:string)=>{store.createGroup(name);return changed();});
  handle('renameGroup',(name:string,nextName:string)=>{store.renameGroup(name,nextName);return changed();});
  handle('deleteGroup',(name:string)=>{store.deleteGroup(name);return changed();});
  handle('saveSettings',settings=>{const state=store.saveSettings(settings);nativeTheme.themeSource=state.settings.theme;emit({type:'state',state});return state;});
  handle('saveSnippets',s=>{store.saveSnippets(s);return changed();});handle('saveBookmarks',b=>{store.saveBookmarks(b);return changed();});
  handle('importSessions',async(format:string)=>{
    if(!['json','openssh'].includes(format))throw new Error('导入格式无效');
    const r=await dialog.showOpenDialog(window!,{title:format==='json'?'导入 winshaw 会话':'导入 OpenSSH 配置',properties:['openFile'],filters:format==='json'?[{name:'JSON',extensions:['json']}]:undefined});
    if(r.canceled||!r.filePaths[0])return null;
    const result=store.importSessions(await readFile(r.filePaths[0],'utf8'),format as 'json'|'openssh');changed();return result;
  });
  handle('exportSessions',async selection=>{
    const snapshot = store.exportSessions(selection);
    const result = await dialog.showSaveDialog(window!, {
      title: '导出会话（不含密码和私钥内容）', defaultPath: 'winshaw-sessions.json', filters: [{name:'JSON',extensions:['json']}]
    });
    if (result.canceled || !result.filePath) return false;
    const stagingDirectory = await mkdtemp(path.join(path.dirname(result.filePath), '.winshaw-export-'));
    try {
      const temporary = path.join(stagingDirectory, 'sessions.json');
      await writeFile(temporary, snapshot, {mode:0o600});
      await rename(temporary, result.filePath);
    } finally {
      await rm(stagingDirectory, {recursive:true,force:true});
    }
    return true;
  });
  handle('connect',async(id:string,input:unknown)=>{
    const s=store.findSession(id);if(!s)throw new Error('会话不存在');
    let jumpCredentials:Credentials|undefined;
    try{
      if(s.jumpSessionId){const jump=store.findSession(s.jumpSessionId);if(jump)jumpCredentials=await prepareCredentials(jump,jump.savedKeyId?{}:store.getCredentials(jump.id)||{},'跳板认证');}
      const c=await prepareCredentials(s,{...(s.savedKeyId?{}:store.getCredentials(id)),...validateCredentials(input)});
      const connection=await ssh.connect(s,c,jumpCredentials);
      const identity=JSON.stringify([s.id,s.host,s.port,s.username]);
      const previous=ssh.list().filter(item=>item.id!==connection.id&&['failed','disconnected'].includes(item.status));
      for(const old of previous)if(connectionIdentities.get(old.id)===identity)await transfers.rebindConnection(old.id,connection.id);
      connectionIdentities.set(connection.id,identity);
      store.markConnected(s.id);if(c.remember!==undefined&&!s.savedKeyId)await store.setCredentials(id,c);changed();return connection;
    }finally{jumpCredentials=undefined;}
  });
  handle('disconnect',(id:string)=>local.has(id)?local.disconnect(id):ssh.disconnect(id));
  handle('duplicateSSHChannel',async(id:string)=>{if(typeof id!=='string')throw new Error('无效的连接标识');const connection=await ssh.duplicateChannel(id);const identity=connectionIdentities.get(id);if(identity)connectionIdentities.set(connection.id,identity);return connection;});
  handle('openLocalShell',()=>local.open());
  ipcMain.on('winshaw:terminalWrite',(event,id,data)=>{if(validSender(event)&&typeof id==='string'&&typeof data==='string'&&data.length<=1024*1024){if(local.has(id))local.write(id,data);else ssh.write(id,data);}});
  ipcMain.on('winshaw:terminalWriteBinary',(event,id,data)=>{if(validSender(event)&&typeof id==='string'){if(local.has(id))local.writeBinary(id,data);else ssh.writeBinary(id,data);}});
  ipcMain.on('winshaw:terminalResize',(event,id,cols,rows)=>{if(validSender(event)&&typeof id==='string'){if(local.has(id))local.resize(id,cols,rows);else ssh.resize(id,cols,rows);}});
  handle('exportLog',async(id:string)=>{const r=await dialog.showSaveDialog(window!,{title:'导出终端日志（包含终端输出，请留意敏感内容）',defaultPath:`winshaw-${Date.now()}.log`});if(r.canceled||!r.filePath)return false;await writeFile(r.filePath,local.has(id)?local.getLog(id):ssh.getLog(id),{mode:0o600});return true;});
  handle('listFiles',l=>files.list(l));handle('mutateFile',m=>files.mutate(m));handle('readText',l=>files.readText(l));handle('writeText',d=>files.writeText(d));
  handle('enqueueTransfer',r=>transfers.enqueue(r));handle('controlTransfer',(id,a)=>transfers.control(id,a));
  handle('pickPath',async(kind:string)=>{if(!['file','directory','upload','upload-directory','key'].includes(kind))throw new Error('选择器类型无效');const r=await dialog.showOpenDialog(window!,{title:kind==='key'?'选择 SSH 私钥':kind==='directory'||kind==='upload-directory'?'选择本地目录':'选择文件或文件夹',properties:kind==='directory'||kind==='upload-directory'?['openDirectory']:kind==='upload'?['openFile','openDirectory','multiSelections']:['openFile']});return r.canceled?[]:r.filePaths;});
  handle('revealPath',(p:string)=>{if(typeof p!=='string'||p.includes('\0')||!path.isAbsolute(p))throw new Error('无效路径');shell.showItemInFolder(p);});
  handle('knownHosts',()=>store.knownHosts());handle('forgetHost',(host:string)=>store.forgetHost(host));
}
function createWindow(){
  initializeServices();
  closeApproved=false;
  window=new BrowserWindow({width:1440,height:940,minWidth:1060,minHeight:700,title:'winshaw',titleBarStyle:'hiddenInset',trafficLightPosition:{x:17,y:16},backgroundColor:store.read().settings.theme==='light'?'#f0f0f0':'#33363c',show:false,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event,url)=>{if(!isTrustedRenderer(url,development))event.preventDefault();});
  window.webContents.session.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  window.once('ready-to-show',()=>window?.show());
  window.on('close',event=>{
    if(transfers.hasActive()&&!closeApproved){event.preventDefault();if(closePromptOpen)return;closePromptOpen=true;
      void dialog.showMessageBox(window!,{type:'warning',title:'仍有文件传输',message:'关闭窗口会停止当前队列',detail:'暂停和未完成任务在退出后不会保留。',buttons:['继续传输','停止并关闭'],defaultId:0,cancelId:0}).then(r=>{closePromptOpen=false;if(r.response===1){closeApproved=true;window?.close();}else exitRequested=false;});}
  });
  window.on('closed',()=>{ai.dispose();transfers.dispose();ssh.dispose();local.dispose();window=null;if(exitRequested)app.quit();});
  void (development?window.loadURL('http://127.0.0.1:5173/'):window.loadURL('winshaw://app/index.html'));
}
function setupMenu(){
  const send=(action:Extract<AppEvent,{type:'menu'}>['action'])=>()=>emit({type:'menu',action});
  const template:Electron.MenuItemConstructorOptions[]=[{label:'winshaw',submenu:[{role:'about'},
    {label:'终端设置…',accelerator:'CmdOrCtrl+,',click:(_item,focusedWindow)=>{
      if(window && (focusedWindow || BrowserWindow.getFocusedWindow())===window)emit({type:'menu',action:'terminal-preferences'});
    }},
    {type:'separator'},{role:'services'},{type:'separator'},{role:'hide'},{role:'hideOthers'},{role:'unhide'},{type:'separator'},{role:'quit'}]},
    {label:'文件',submenu:[{label:'新建会话',accelerator:'CmdOrCtrl+N',click:send('new-session')},{label:'新建本地终端',accelerator:'CmdOrCtrl+T',click:send('local-shell')},{label:'终端工作区',accelerator:'CmdOrCtrl+1',click:send('terminal')},{label:'文件工作区',accelerator:'CmdOrCtrl+2',click:send('files')},{type:'separator'},
      {label:'关闭当前标签',accelerator:'CmdOrCtrl+W',click:(_item,focusedWindow)=>{
        const target=focusedWindow||BrowserWindow.getFocusedWindow();
        if(target&&target!==window)target.close();
        else if(target===window)emit({type:'menu',action:'close-tab'});
      }},
      {label:'关闭窗口',role:'close',accelerator:'CmdOrCtrl+Shift+W'}]},
    {label:'编辑',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'},{label:'终端查找',accelerator:'CmdOrCtrl+F',click:send('search')}]},
    {label:'显示',submenu:[{role:'reload'},{role:'togglefullscreen'}]},
    {label:'窗口',submenu:[{role:'minimize'},{role:'zoom'},{role:'front'}]}];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
if(!app.requestSingleInstanceLock())app.quit();
else{
  app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.focus();}});
  void app.whenReady().then(async()=>{
    const renderer=path.resolve(__dirname,'../renderer');
    protocol.handle('winshaw',request=>{try{const url=new URL(request.url);if(url.hostname!=='app')return new Response('Forbidden',{status:403});const file=path.resolve(renderer,`.${decodeURIComponent(url.pathname)}`);if(!file.startsWith(renderer+path.sep))return new Response('Forbidden',{status:403});return net.fetch(pathToFileURL(file).toString());}catch{return new Response('Invalid path',{status:400});}});
    store=new Store(app.getPath('userData'),{encrypt:text=>safeStorage.encryptStringAsync(text),decrypt:async buffer=>(await safeStorage.decryptStringAsync(buffer)).result});
    await store.initializeSecrets();
    aiStore=new AIStore(app.getPath('userData'),{encrypt:text=>safeStorage.encryptStringAsync(text),decrypt:async buffer=>(await safeStorage.decryptStringAsync(buffer)).result});
    try{await aiStore.initialize();}catch(error){aiConfigError=error instanceof Error?error.message:'AI 配置不可用';}
    keyStore=new SSHKeyStore(app.getPath('userData'),{encrypt:text=>safeStorage.encryptStringAsync(text),decrypt:async buffer=>(await safeStorage.decryptStringAsync(buffer)).result});
    try{await keyStore.initialize();}catch{keyStoreError='SSH Key 库不可用，请检查本机配置文件后重新启动应用。';}
    nativeTheme.themeSource=store.read().settings.theme;setupIPC();setupMenu();createWindow();
  }).catch(error=>{dialog.showErrorBox('winshaw 启动失败',error instanceof Error?error.message:String(error));app.quit();});
  app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0&&store)createWindow();});
  app.on('before-quit',()=>{exitRequested=true;});
  app.on('window-all-closed',()=>{if(process.platform!=='darwin'||exitRequested)app.quit();});
}
