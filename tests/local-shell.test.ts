import test from 'node:test';
import assert from 'node:assert/strict';
import {LocalShellService} from '../src/main/local-shell';
import {waitUntil} from '../scripts/test-utils';
import type {AppEvent,ConnectionInfo} from '../src/shared/types';

test('local shell runs commands in a resizable pseudo terminal and cleans up on close',{skip:process.platform!=='darwin'},async()=>{
  let output='';const states:ConnectionInfo['status'][]=[];
  const service=new LocalShellService((event:AppEvent)=>{if(event.type==='terminal')output+=event.data;else if(event.type==='connection')states.push(event.connection.status);});
  const info=service.open();
  try{
    assert.equal(info.kind,'local');assert.equal(info.status,'ready');assert.ok(service.has(info.id));
    service.resize(info.id,123,41);
    await new Promise(resolve=>setTimeout(resolve,1500));
    service.write(info.id,"stty size; printf 'winshaw-%s\\n' \"$(basename \"$0\")\"\r");
    await waitUntil(()=>/winshaw-[-\w]+\r?\n/.test(output),'local shell command output',20000,50);
    assert.match(output,/41 123/);
    assert.match(output,/winshaw--?bash/,'local tabs default to bash');
    assert.doesNotMatch(output,/default interactive shell is now zsh/);
    assert.doesNotMatch(output,/winshaw-tty/,'tty bootstrap marker must not reach the terminal');
  }finally{service.disconnect(info.id);}
  assert.equal(service.list()[0].status,'disconnected');
  assert.deepEqual(states.slice(-2),['closing','disconnected']);
  assert.match(service.getLog(info.id),/winshaw--?bash/);
});
