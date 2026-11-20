import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import type { Session, ExportSessionSelection } from '../src/shared/types';

function newStore(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'winshaw-export-selection-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Store(dir);
}

function save(store: Store, id: string, group: string, patch: Partial<Session> = {}) {
  return store.saveSession({
    id, name: id, host: `${id}.example`, port: 22, username: 'operator',
    auth: 'password', group, ...patch
  });
}

interface ExportFile { version: number; groups: string[]; sessions: Session[] }

test('selected sessions keep store order and include only their groups and selected empty groups', t => {
  const store = newStore(t);
  store.createGroup('Empty');
  store.createGroup('Unused empty');
  save(store, 'app', 'Production');
  save(store, 'unselected', 'Production');
  save(store, 'proxy', 'Operations');
  save(store, 'ungrouped', '');
  save(store, 'other', '未分组');

  const file: ExportFile = JSON.parse(store.exportSessions({
    sessionIds: ['ungrouped', 'proxy', 'app', 'app'], groups: ['Empty', 'Empty']
  }));
  assert.equal(file.version, 1);
  assert.deepEqual(file.sessions.map(s => s.id), ['app', 'proxy', 'ungrouped']);
  assert.deepEqual(file.groups, ['Empty', 'Production', 'Operations']);

  const dest = newStore(t);
  dest.importSessions(JSON.stringify(file), 'json');
  assert.deepEqual(dest.read().groups, file.groups);
  assert.deepEqual(dest.read().sessions.map(s => s.group), ['Production', 'Operations', '']);
});

test('selecting group metadata never picks up sessions added after the selection was made', t => {
  const store = newStore(t);
  store.createGroup('Servers');
  const selection: ExportSessionSelection = { sessionIds: [], groups: ['Servers'] };
  save(store, 'later', 'Servers');
  const file: ExportFile = JSON.parse(store.exportSessions(selection));
  assert.deepEqual(file.groups, ['Servers']);
  assert.deepEqual(file.sessions, []);
});

test('an empty group-only selection stays importable and cannot be mistaken for all sessions', t => {
  const store = newStore(t);
  save(store, 'keep-private', '');
  store.createGroup('未分组');
  const file = store.exportSessions({ sessionIds: [], groups: ['未分组'] });
  assert.deepEqual(JSON.parse(file), { version: 1, sessions: [], groups: ['未分组'] });
  const dest = newStore(t);
  dest.importSessions(file, 'json');
  assert.deepEqual(dest.read().groups, ['未分组']);
  assert.equal(dest.read().sessions.length, 0);
});

test('missing jump links require explicit approval; stripping applies only to external links in the export copy', t => {
  const store = newStore(t);
  save(store, 'edge', 'Jump');
  save(store, 'inner-edge', 'Other jump');
  save(store, 'private', 'Targets', { jumpSessionId: 'edge' });
  save(store, 'second', 'Targets', { jumpSessionId: 'inner-edge' });
  const selection = { sessionIds: ['private','second','inner-edge'], groups: [] };
  assert.throws(() => store.exportSessions(selection), /private.*edge/u);
  const subset: ExportFile = JSON.parse(store.exportSessions({ ...selection, omitUnselectedJumpLinks: true }));
  assert.deepEqual(subset.sessions.map(s => [s.id, s.jumpSessionId]), [
    ['inner-edge', undefined], ['private', undefined], ['second', 'inner-edge']
  ]);
  assert.deepEqual(subset.groups, ['Other jump', 'Targets']);
  assert.equal(store.findSession('private')?.jumpSessionId, 'edge');
  const dest = newStore(t);
  const imported = dest.importSessions(JSON.stringify(subset), 'json');
  assert.equal(imported.sessions[2].jumpSessionId, imported.sessions[0].id);
});

test('invalid, empty, or stale requests are rejected without falling back to exporting all sessions', t => {
  const store = newStore(t);
  save(store, 'valid', 'Good');
  for (const value of [null, false, [], {}, {groups:['Good']}, {sessionIds:['valid']},
    {groups:[],sessionIds:[]}, {groups:[3],sessionIds:[]}, {groups:[''],sessionIds:['valid']},
    {groups:[],sessionIds:[null]}, {groups:[],sessionIds:['valid','gone']},
    {groups:['Good','Renamed'],sessionIds:[]}, {groups:[],sessionIds:['valid'],omitUnselectedJumpLinks:'false'}
  ]) {
    assert.throws(() => store.exportSessions(value as ExportSessionSelection));
  }
});

test('explicit select-all equals legacy full export and includes no secrets or extra fields', t => {
  const store = newStore(t);
  store.createGroup('Empty');
  store.saveSession({id:'key-session',name:'Key',group:'Saved',host:'target.example',port:22,username:'u',
    auth:'key',savedKeyId:'shared-key',password:'secretPassword',passphrase:'secretPhrase',privateKey:'secretPrivateKey'});
  const partial = store.exportSessions({sessionIds:['key-session'],groups:['Empty']});
  assert.deepEqual(JSON.parse(partial), JSON.parse(store.exportSessions()));
  assert.doesNotMatch(partial, /secretPassword|secretPhrase|secretPrivateKey/);
  assert.deepEqual(Object.keys(JSON.parse(partial)).sort(), ['groups', 'sessions', 'version']);
  assert.equal(JSON.parse(partial).sessions[0].savedKeyId, 'shared-key');
});
