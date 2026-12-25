import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { reaches } from '../isolated.js';

test('reaches: an open port counts; a refused one, or one that never answers, does not', async t => {
  const server = net.createServer(s => s.destroy());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  assert.equal(await reaches(`127.0.0.1:${port}`), true);
  await new Promise(r => server.close(r));
  assert.equal(await reaches(`127.0.0.1:${port}`), false);
  const start = Date.now();
  assert.equal(await reaches('192.0.2.1:8443', 300), false);
  assert.ok(Date.now() - start < 2000);
});
