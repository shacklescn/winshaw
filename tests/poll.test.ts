import test from 'node:test';
import assert from 'node:assert/strict';
import {waitUntil} from '../scripts/test-utils';
test('integration polling awaits an async false condition instead of accepting its Promise',async()=>{
  let checks=0;
  await waitUntil(async()=>{await Promise.resolve();checks++;return checks>=3;},'asynchronous readiness',500,1);
  assert.equal(checks,3);
});
test('integration polling times out when an asynchronous condition never becomes true',async()=>{
  await assert.rejects(waitUntil(async()=>false,'never ready',20,1),/Timed out: never ready/);
});
