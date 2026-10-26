import {contextBridge,ipcRenderer} from 'electron';
contextBridge.exposeInMainWorld('authDialog',{answer:(values:string[]|null)=>ipcRenderer.send('auth:answer',values)});
