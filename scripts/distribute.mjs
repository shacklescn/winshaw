import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,symlink,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
const {version}=JSON.parse(await readFile('package.json','utf8'));
const app=path.resolve(`release/${version}/mac-arm64/winshaw.app`);
const output=path.resolve(`release/winshaw-${version}-arm64.dmg`);
const stage=await mkdtemp(path.join(tmpdir(),'winshaw-dmg-'));
function run(command,args){const result=spawnSync(command,args,{stdio:'inherit'});if(result.error)throw result.error;if(result.status!==0)throw new Error(`${command} failed (${result.status})`);}
try{
  run('codesign',['--verify','--deep','--strict',app]);
  run('ditto',[app,path.join(stage,'winshaw.app')]);
  await symlink('/Applications',path.join(stage,'Applications'));
  run('hdiutil',['create','-volname','winshaw','-srcfolder',stage,'-ov','-format','UDZO',output]);
  run('hdiutil',['verify',output]);
  const digest=createHash('sha256').update(await readFile(output)).digest('hex');
  const sums = version.includes('-') ? output + '.sha256' : 'release/SHA256SUMS';
  await writeFile(sums,`${digest}  ${path.basename(output)}\n`);
  console.log(`Disk image ready: ${output}`);
}finally{await rm(stage,{recursive:true,force:true});}
