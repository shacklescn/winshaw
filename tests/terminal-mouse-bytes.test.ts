import test from 'node:test';
import assert from 'node:assert/strict';
import { SSHService } from '../src/main/ssh';
import { startReadlineServer } from './helpers/readline-server';

test('legacy mouse reports preserve individual bytes while ordinary terminal text uses UTF-8', async t => {
  const server = await startReadlineServer();
  const ssh = new SSHService({
    emit() {}, confirmHost: async () => true, promptAuth: async () => null,
    resolveSession: () => undefined, getCredentials: () => undefined,
  });
  t.after(async () => { ssh.dispose(); await server.close(); });
  const { host, port, username, password } = server;
  const connection = await ssh.connect({
    id: 'legacy-mouse', name: 'Legacy mouse', group: '', host, port, username,
    auth: 'password', favorite: false, color: '', tags: [], keepalive: 10, remotePath: '/', tunnels: [],
  }, { password });

  // VT200 wheel-up at column 123, row 223. Both coordinates exceed the ASCII range.
  const bytes = Buffer.from([0x1b, 0x5b, 0x4d, 0x60, 0x9b, 0xff]);
  const report = bytes.toString('latin1');
  for (const invalid of [null, 1, {}, 'hello!', '\x1b[A', '\x1b[M\x1f!!', '\x1b[M\x60 !', '\x1b[M\x60!\u0100', report + '\n']) {
    ssh.writeBinary(connection.id, invalid);
  }
  ssh.writeBinary('unknown-connection', report);
  ssh.writeBinary(connection.id, report);
  ssh.write(connection.id, '中文');
  // Opening a new SSH channel is a round-trip barrier after the queued terminal writes.
  await ssh.getSFTP(connection.id);
  assert.deepEqual(Buffer.concat(server.sessions[0].input), Buffer.concat([bytes, Buffer.from('中文', 'utf8')]));
});
