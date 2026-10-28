import test from 'node:test';
import assert from 'node:assert/strict';
import { isTrustedRenderer, escapeHTML, validAuthAnswers } from '../src/main/security';
test('privileged RPC is limited to the exact application origin and entry page',()=>{
  assert.equal(isTrustedRenderer('winshaw://app/index.html'),true);
  for(const u of ['https://example.com','winshaw://evil/index.html','winshaw://app/other.html','winshaw://app/index.html/evil','data:text/html,test','file:///tmp/index.html','http://127.0.0.1:5173/'])assert.equal(isTrustedRenderer(u),false);
  assert.equal(isTrustedRenderer('http://127.0.0.1:5173/',true),true);
  assert.equal(isTrustedRenderer('http://127.0.0.1:5173.evil.test/',true),false);
});
test('server supplied authentication prompts are rendered as text',()=>{
  assert.equal(escapeHTML('<img src=x onerror="evil"> & \'test\''),'&lt;img src=x onerror=&quot;evil&quot;&gt; &amp; &#39;test&#39;');
});
test('native authentication accepts answers at the shared passphrase length limit',()=>{
  assert.equal(validAuthAnswers(['x'.repeat(65536)],1),true);
  assert.equal(validAuthAnswers(['x'.repeat(65535),''],2),true);
  assert.equal(validAuthAnswers([],0),true);
});
test('native authentication rejects oversized, non-string and wrong-count answers',()=>{
  for(const value of [['x'.repeat(65537)],[7],[null],[undefined],['one','two'],[],null,'text',{0:'one',length:1}]) {
    assert.equal(validAuthAnswers(value,1),false);
  }
  assert.equal(validAuthAnswers(['one'],2),false);
});
