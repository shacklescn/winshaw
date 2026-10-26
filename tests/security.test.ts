import test from 'node:test';
import assert from 'node:assert/strict';
import { isTrustedRenderer, escapeHTML } from '../src/main/security';
test('privileged RPC is limited to the exact application origin and entry page',()=>{
  assert.equal(isTrustedRenderer('winshaw://app/index.html'),true);
  for(const u of ['https://example.com','winshaw://evil/index.html','winshaw://app/other.html','winshaw://app/index.html/evil','data:text/html,test','file:///tmp/index.html','http://127.0.0.1:5173/'])assert.equal(isTrustedRenderer(u),false);
  assert.equal(isTrustedRenderer('http://127.0.0.1:5173/',true),true);
  assert.equal(isTrustedRenderer('http://127.0.0.1:5173.evil.test/',true),false);
});
test('server supplied authentication prompts are rendered as text',()=>{
  assert.equal(escapeHTML('<img src=x onerror="evil"> & \'test\''),'&lt;img src=x onerror=&quot;evil&quot;&gt; &amp; &#39;test&#39;');
});
