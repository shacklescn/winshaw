import test from 'node:test';
import assert from 'node:assert/strict';
import { SSHService } from '../src/main/ssh';
import type { Session } from '../src/shared/types';
import { startTestServer } from './helpers/ssh-server';

type Size = { cols: number; rows: number };
const sessionFor = (server: { host: string; port: number; username: string }): Session => ({ id: 'geometry', name: 'Geometry fixture', group: '', ...server, auth: 'password', favorite: false, color: '#6699ff', tags: [], keepalive: 10, remotePath: '/', tunnels: [] });

test('resizes sent during connection become the initial SSH PTY size', async t => {
  const requests: Size[] = [];
  const server = await startTestServer({ onPty: size => requests.push(size) });
  let ssh: SSHService;
  ssh = new SSHService({ emit: () => {}, confirmHost: async () => {
    const id = ssh.list()[0].id;
    ssh.resize(id, 132, 38); ssh.resize(id, 147, 43);
    for (const [cols, rows] of [[0, 43], [147, 0], [1001, 43], [147.5, 43], [147, NaN]]) ssh.resize(id, cols, rows);
    return true;
  }, promptAuth: async () => null, resolveSession: () => undefined, getCredentials: () => undefined });
  t.after(async () => { ssh.dispose(); await server.close(); });
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  assert.equal(connection.status, 'ready'); assert.deepEqual(requests, [{ cols: 147, rows: 43 }]);
});

test('a resize arriving after the PTY request is replayed when the shell opens', async t => {
  const requests: Size[] = [], changes: Size[] = [];
  let ssh: SSHService;
  const server = await startTestServer({ onPty: size => { requests.push(size); ssh.resize(ssh.list()[0].id, 159, 47); }, onWindowChange: size => changes.push(size) });
  ssh = new SSHService({ emit: () => {}, confirmHost: async () => { ssh.resize(ssh.list()[0].id, 137, 41); return true; }, promptAuth: async () => null, resolveSession: () => undefined, getCredentials: () => undefined });
  t.after(async () => { ssh.dispose(); await server.close(); });
  const connection = await ssh.connect(sessionFor(server), { password: server.password });
  // A subsequent SFTP round-trip is a barrier for prior SSH window-change messages.
  await ssh.getSFTP(connection.id);
  assert.deepEqual(requests, [{ cols: 137, rows: 41 }]);
  assert.deepEqual(changes, [{ cols: 159, rows: 47 }]);
});

test('geometry changes are per connection and identical fits do not resend PTY resizes', async t => {
  const changes: Size[] = [];
  const server = await startTestServer({ onWindowChange: size => changes.push(size) });
  const ssh = new SSHService({ emit: () => {}, confirmHost: async () => true, promptAuth: async () => null, resolveSession: () => undefined, getCredentials: () => undefined });
  t.after(async () => { ssh.dispose(); await server.close(); });
  const first = await ssh.connect(sessionFor(server), { password: server.password });
  ssh.resize(first.id, 156, 42); ssh.resize(first.id, 156, 42);
  await ssh.getSFTP(first.id);
  assert.deepEqual(changes, [{ cols: 156, rows: 42 }]);
  ssh.disconnect(first.id); ssh.resize(first.id, 199, 59);
  const second = await ssh.connect(sessionFor(server), { password: server.password });
  ssh.resize(second.id, 81, 33); ssh.resize(second.id, 81, 33);
  await ssh.getSFTP(second.id);
  assert.deepEqual(changes, [{ cols: 156, rows: 42 }, { cols: 81, rows: 33 }]);
});
