import { BrowserWindow, ipcMain } from 'electron';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { AuthPrompt } from '../shared/types';
import { escapeHTML } from './security';

export function promptAuthentication(parent:BrowserWindow,prompt:AuthPrompt):Promise<string[]|null>{
  if(prompt.prompts.length>16) return Promise.reject(new Error('服务器认证提示数量过多'));
  return new Promise(resolve=>{
    const child=new BrowserWindow({width:470,height:Math.min(750,260+prompt.prompts.length*78),parent,modal:true,
      title:'winshaw · 身份认证',show:false,resizable:false,minimizable:false,maximizable:false,
      webPreferences:{preload:path.join(__dirname,'auth-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    let settled=false;
    const finish=(answer:string[]|null)=>{if(settled)return;settled=true;clearTimeout(timer);ipcMain.removeListener('auth:answer',receive);resolve(answer);if(!child.isDestroyed())child.close();};
    const receive=(event:Electron.IpcMainEvent,values:unknown)=>{
      if(event.sender!==child.webContents||event.senderFrame!==child.webContents.mainFrame)return;
      if(values===null)finish(null);
      else if(Array.isArray(values)&&values.length===prompt.prompts.length&&values.every(v=>typeof v==='string'&&v.length<65536))finish(values);
    };
    ipcMain.on('auth:answer',receive);
    const timer=setTimeout(()=>finish(null),5*60*1000);
    child.on('closed',()=>finish(null));
    child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    child.webContents.on('will-navigate',e=>e.preventDefault());
    const script=`document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();window.authDialog.answer([...document.querySelectorAll('input')].map(i=>i.value));});document.querySelector('#cancel').addEventListener('click',()=>window.authDialog.answer(null));document.querySelector('input')?.focus();`;
    const hash=createHash('sha256').update(script).digest('base64');
    const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'"><style>body{background:#151c26;color:#edf1f7;font:14px -apple-system,BlinkMacSystemFont,sans-serif;margin:28px}h2{font-size:19px}p{white-space:pre-wrap;color:#a7b4c8;line-height:1.5}label{display:block;margin:18px 0 7px}input{box-sizing:border-box;width:100%;padding:11px;color:#eef2f9;background:#0d131c;border:1px solid #354357;border-radius:7px;font-size:14px}footer{display:flex;justify-content:flex-end;gap:10px;margin-top:25px}button{border:0;border-radius:6px;padding:9px 17px;background:#263448;color:#f0f5ff;cursor:pointer}button[type=submit]{background:#76dec1;color:#10251e}</style><h2>${escapeHTML(prompt.name.slice(0,200)||'服务器身份认证')}</h2><p>${escapeHTML(prompt.instructions.slice(0,4000))}</p><form>${prompt.prompts.map((p,i)=>`<label for="p${i}">${escapeHTML(p.prompt.slice(0,2000))}</label><input id="p${i}" type="${p.echo?'text':'password'}" autocomplete="off" spellcheck="false">`).join('')}<footer><button type="button" id="cancel">取消</button><button type="submit">继续</button></footer></form><script>${script}</script></html>`;
    child.once('ready-to-show',()=>child.show());
    void child.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(()=>finish(null));
  });
}
