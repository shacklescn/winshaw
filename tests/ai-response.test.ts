import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAIResponse, canDraftAIBlock } from '../src/renderer/ai-response';

test('preserves prose and HTML as literal text', () => {
  const text = '<img src=x onerror=alert(1)>\nRun `pwd` yourself.';
  assert.deepEqual(parseAIResponse(text), [{ kind: 'text', text }]);
  assert.deepEqual(parseAIResponse(''), []);
});

test('separates fenced shell commands from surrounding prose', () => {
  assert.deepEqual(parseAIResponse('Inspect files:\n```bash\nls -la\npwd\n```\nReview first.'), [
    { kind: 'text', text: 'Inspect files:\n' },
    { kind: 'code', text: 'ls -la\npwd', language: 'bash' },
    { kind: 'text', text: 'Review first.' },
  ]);
});

test('keeps unclosed fences as prose so partial commands cannot become drafts', () => {
  const text = 'Answer\n```sh\nrm -rf /tmp/example';
  assert.deepEqual(parseAIResponse(text), [{ kind: 'text', text }]);
});

test('recognizes empty language, language case and CRLF without executing markup', () => {
  assert.deepEqual(parseAIResponse('```\r\necho safe\r\n```\r\n```HTML\r\n<script>alert(1)</script>\r\n```'), [
    { kind: 'code', text: 'echo safe', language: '' },
    { kind: 'code', text: '<script>alert(1)</script>', language: 'html' },
  ]);
});

test('requires matching full-line fences and preserves nested shorter backticks', () => {
  assert.deepEqual(parseAIResponse('````sh\necho "```"\n```\n````'), [
    { kind: 'code', text: 'echo "```"\n```', language: 'sh' },
  ]);
  assert.deepEqual(parseAIResponse('inline ```sh echo no```'), [{ kind: 'text', text: 'inline ```sh echo no```' }]);
});

test('only shell or unlabeled code can be handed to a terminal draft', () => {
  for (const language of ['', 'sh', 'bash', 'shell', 'zsh', 'ksh', 'fish']) {
    assert.equal(canDraftAIBlock({ kind: 'code', text: 'pwd', language }), true, language);
  }
  for (const language of ['html', 'python', 'json', 'javascript', 'console', 'powershell', 'bash title=test']) {
    assert.equal(canDraftAIBlock({ kind: 'code', text: 'pwd', language }), false, language);
  }
  assert.equal(canDraftAIBlock({ kind: 'text', text: 'pwd' }), false);
  assert.equal(canDraftAIBlock({ kind: 'code', text: '   ', language: 'sh' }), false);
});
