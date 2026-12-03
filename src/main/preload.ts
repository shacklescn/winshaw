import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AppEvent, WinshawAPI } from '../shared/types';
const invoke=(method:string,...args:unknown[])=>ipcRenderer.invoke(`winshaw:${method}`,...args);
const api:WinshawAPI={
  listSSHKeys:()=>invoke('listSSHKeys'),importSSHKey:input=>invoke('importSSHKey',input),
  renameSSHKey:(id,name)=>invoke('renameSSHKey',id,name),deleteSSHKey:id=>invoke('deleteSSHKey',id),exportSSHKey:id=>invoke('exportSSHKey',id),
  aiConfig:()=>invoke('aiConfig'),saveAIConfig:config=>invoke('saveAIConfig',config),
  askAI:request=>invoke('askAI',request),cancelAI:id=>invoke('cancelAI',id),
  bootstrap:()=>invoke('bootstrap'),
  saveSession:(s,c)=>invoke('saveSession',s,c),deleteSession:id=>invoke('deleteSession',id),
  createGroup:name=>invoke('createGroup',name),renameGroup:(name,nextName)=>invoke('renameGroup',name,nextName),deleteGroup:name=>invoke('deleteGroup',name),
  saveSettings:s=>invoke('saveSettings',s),saveSnippets:s=>invoke('saveSnippets',s),saveBookmarks:b=>invoke('saveBookmarks',b),
  importSessions:f=>invoke('importSessions',f),exportSessions:selection=>invoke('exportSessions',selection),
  connect:(id,c)=>invoke('connect',id,c),disconnect:id=>invoke('disconnect',id),duplicateSSHChannel:id=>invoke('duplicateSSHChannel',id),openLocalShell:()=>invoke('openLocalShell'),
  terminalWrite:(id,data)=>ipcRenderer.send('winshaw:terminalWrite',id,data),
  terminalWriteBinary:(id,data)=>ipcRenderer.send('winshaw:terminalWriteBinary',id,data),
  terminalResize:(id,cols,rows)=>ipcRenderer.send('winshaw:terminalResize',id,cols,rows),
  exportLog:id=>invoke('exportLog',id),listFiles:l=>invoke('listFiles',l),mutateFile:m=>invoke('mutateFile',m),
  readText:l=>invoke('readText',l),writeText:d=>invoke('writeText',d),
  enqueueTransfer:r=>invoke('enqueueTransfer',r),controlTransfer:(id,a)=>invoke('controlTransfer',id,a),
  pickPath:k=>invoke('pickPath',k),droppedFilePath:f=>webUtils.getPathForFile(f),revealPath:p=>invoke('revealPath',p),
  knownHosts:()=>invoke('knownHosts'),forgetHost:h=>invoke('forgetHost',h),
  onEvent:callback=>{const listener=(_event:Electron.IpcRendererEvent,event:AppEvent)=>callback(event);ipcRenderer.on('winshaw:event',listener);return()=>ipcRenderer.removeListener('winshaw:event',listener);}
};
contextBridge.exposeInMainWorld('winshaw',api);
