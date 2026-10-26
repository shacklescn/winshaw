import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
const arch=process.argv[2]||process.arch;
if(!['arm64','x64'].includes(arch))throw new Error('Supported Mac architectures: arm64, x64');
if(process.platform!=='darwin')throw new Error('Build the macOS application on macOS');
function run(command,args){const result=spawnSync(command,args,{stdio:'inherit'});if(result.error)throw result.error;if(result.status!==0)process.exit(result.status||1);}
if(!existsSync('build/icon.icns')){run('swift',['scripts/icon.swift']);run('iconutil',['-c','icns','build/icon.iconset','-o','build/icon.icns']);}
const {version}=JSON.parse(readFileSync('package.json','utf8'));
const output=path.resolve('release',version);
const args=['node_modules/electron-builder/out/cli/cli.js','--mac','dir',`--${arch}`,`--config.directories.output=${output}`];
if(arch===process.arch&&existsSync('node_modules/electron/dist/Electron.app'))args.push('--config.electronDist=node_modules/electron/dist');
run(process.execPath,args);
const app=path.join(output,arch==='arm64'?'mac-arm64':'mac','winshaw.app');
// Local ad-hoc signature. Distribution identity and Apple notarization are separate.
run('codesign',['--force','--deep','--sign','-',app]);
run('codesign',['--verify','--deep','--strict',app]);
console.log(`Local macOS app built: ${app}`);
