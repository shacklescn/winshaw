import { copyFileSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { context } from 'esbuild';
const require=createRequire(import.meta.url);
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js'],{stdio:'inherit'});
const watcher=await context({entryPoints:['src/main/index.ts','src/main/preload.ts','src/main/auth-preload.ts'],bundle:true,platform:'node',target:'node22',format:'cjs',outdir:'dist/main',outExtension:{'.js':'.cjs'},external:['electron','ssh2']});
mkdirSync('dist/main', { recursive: true });
copyFileSync('backend/pkg/winshaw_bg.wasm', 'dist/main/winshaw_bg.wasm');
await watcher.watch();
for(let attempt=0;attempt<60;attempt++) {try{const response=await fetch('http://127.0.0.1:5173/');if(response.ok)break;}catch{}await new Promise(r=>setTimeout(r,250));}
const electron=spawn(require('electron'),['.'],{stdio:'inherit',env:{...process.env,WINSHAW_DEV:'1'}});
async function close(){electron.kill();vite.kill();await watcher.dispose();process.exit();}
electron.on('exit',close);process.on('SIGINT',close);process.on('SIGTERM',close);
