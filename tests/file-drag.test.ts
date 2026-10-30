import test from 'node:test';
import assert from 'node:assert/strict';
import { FileDragRegistry, type FileDragPanes, type FileDragSnapshot } from '../src/renderer/file-drag';

const snapshot = (side: 'local' | 'remote', key: string = side, path = side === 'local' ? '/local' : '/remote'): FileDragSnapshot => ({
  key,
  location: { side, path, connectionId: side === 'remote' ? 'connection-a' : undefined },
  host: side,
  entries: [{ name: 'one.txt', path: `${path}/one.txt`, type: 'file', size: 3, mode: 0o100644, mtime: 1 }],
});
const panes = (): FileDragPanes => ({ local: snapshot('local'), remote: snapshot('remote') });

test('internal drag freezes its source batch and consumes its opaque token once', () => {
  const registry = new FileDragRegistry();
  const current = panes();
  const source = current.local!;
  const token = registry.begin(source, current)!;
  assert.equal(typeof token, 'string');
  assert.equal(token.includes('/local'), false);
  source.entries[0].path = '/changed';
  source.location.path = '/changed';
  // The latest valid pane is separate from the mutable source caller.
  const live = panes();
  const captured = registry.take(token, live, 'remote')!;
  assert.equal(captured.entries[0].path, '/local/one.txt');
  assert.equal(captured.location.path, '/local');
  assert.ok(Object.isFrozen(captured));
  assert.ok(Object.isFrozen(captured.location));
  assert.ok(Object.isFrozen(captured.entries));
  assert.ok(Object.isFrozen(captured.entries[0]));
  assert.equal(registry.take(token, live, 'remote'), undefined, 'consumed tokens cannot replay');
});

test('internal drag rejects raw external JSON, unknown tokens, and same-side targets', () => {
  const registry = new FileDragRegistry();
  const current = panes();
  assert.equal(registry.take('{"path":"/etc/passwd"}', current, 'remote'), undefined);
  const token = registry.begin(current.local!, current)!;
  assert.equal(registry.preview(current, 'local'), undefined);
  assert.equal(registry.take(token, current, 'local'), undefined);
  const next = registry.begin(current.local!, current)!;
  assert.equal(registry.take('foreign-token', current, 'remote'), undefined);
  assert.equal(registry.take(next, current, 'remote'), undefined, 'rejected drop clears the active gesture');
});

test('source or destination path, connection, refresh and loading changes invalidate a drag', () => {
  const cases: Array<[string, (current: FileDragPanes) => FileDragPanes]> = [
    ['source path', current => ({ ...current, local: snapshot('local', 'new-local', '/elsewhere') })],
    ['destination path', current => ({ ...current, remote: snapshot('remote', 'new-remote', '/elsewhere') })],
    ['refresh', current => ({ ...current, local: snapshot('local', 'local-refreshed') })],
    ['source loading', current => ({ ...current, local: undefined })],
    ['remote not ready', current => ({ ...current, remote: undefined })],
    ['connection changed', current => ({ ...current, remote: { ...current.remote!, location: { ...current.remote!.location, connectionId: 'connection-b' } } })],
  ];
  for (const [label, change] of cases) {
    const registry = new FileDragRegistry();
    const current = panes();
    const token = registry.begin(current.local!, current)!;
    assert.equal(registry.preview(change(current), 'remote'), undefined, label);
    registry.invalidate(change(current));
    assert.equal(registry.take(token, current, 'remote'), undefined, `${label}: cannot revive after returning to old pane`);
  }
});

test('remote-to-local drags require the same ready remote source and local destination', () => {
  const registry = new FileDragRegistry();
  const current = panes();
  const token = registry.begin(current.remote!, current)!;
  assert.equal(registry.preview(current, 'local')?.location.connectionId, 'connection-a');
  assert.equal(registry.take(token, { ...current, remote: undefined }, 'local'), undefined);
  const valid = registry.begin(current.remote!, current)!;
  assert.equal(registry.take(valid, current, 'local')?.entries[0].path, '/remote/one.txt');
});

test('clearing, replacing, empty sources and missing opposite panes cannot leave usable tokens', () => {
  const registry = new FileDragRegistry();
  const current = panes();
  const first = registry.begin(current.local!, current)!;
  const second = registry.begin(current.remote!, current)!;
  assert.notEqual(first, second);
  assert.equal(registry.take(first, current, 'remote'), undefined);
  const third = registry.begin(current.local!, current)!;
  registry.clear();
  assert.equal(registry.take(third, current, 'remote'), undefined);
  assert.equal(registry.begin({ ...current.local!, entries: [] }, current), undefined);
  assert.equal(registry.begin(current.local!, { local: current.local, remote: undefined }), undefined);
  assert.equal(registry.begin(snapshot('local', 'stale'), current), undefined);
});
