import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../pool.js';

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
function fakeConn() {
  return { sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
}
function fakeDocker() {
  return {
    created: [], removed: [],
    async createBrowser(o) { this.created.push(o); return 'c' + this.created.length; },
    async removeContainer(id) { this.removed.push(id); },
  };
}

let docker, pool, n;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  docker = fakeDocker(); n = 0;
  pool = createPool({ docker, makeToken: () => 'tok' + ++n, size: 2, random: () => 0.5 });
});
afterEach(() => { pool.stop(); mock.timers.reset(); });

// container i (1-based) boots and reports in on its own socket
async function boot(i) {
  const conn = fakeConn();
  pool.onMessage(conn, { type: 'pool-ready', token: docker.created[i - 1].token });
  return conn;
}
// answer the health check the pool just sent on conn
const answer = conn => pool.onMessage(conn, { type: 'health-ok' });

test('fill starts `size` containers, each with its own token', async () => {
  pool.fill(); await flush();
  assert.deepEqual(docker.created, [{ token: 'tok1' }, { token: 'tok2' }]);
});

test('a socket with an unknown token is closed, not pooled', async () => {
  pool.fill(); await flush();
  const conn = fakeConn();
  pool.onMessage(conn, { type: 'pool-ready', token: 'forged' });
  assert.equal(conn.closed, true);
  const other = fakeConn();
  pool.onMessage(other, { type: 'health-ok' }); // never said pool-ready
  assert.equal(other.closed, true);
});

test('take checks the container is alive, hands it out and starts a replacement', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1);
  const taken = pool.take(); await flush();
  assert.deepEqual(c1.sent.at(-1), { type: 'health' });
  answer(c1);
  const box = await taken;
  assert.equal(box.id, 'c1');
  assert.equal(box.conn, c1);
  await flush();
  assert.equal(docker.created.length, 3); // c2 still booting + one replacement for c1
});

test('take skips a container that does not answer within 2s and uses the next', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1), c2 = await boot(2);
  const taken = pool.take(); await flush();
  mock.timers.tick(2000); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.equal(c1.closed, true);
  answer(c2);
  assert.equal((await taken).id, 'c2');
});

test('take on an empty pool waits for the next container to report in', async () => {
  pool.fill(); await flush();
  let box = null;
  pool.take().then(b => { box = b; }); await flush();
  assert.equal(box, null);
  assert.equal(docker.created.length, 3); // the waiting share gets its own container on top of the 2 idle
  const c1 = await boot(1); await flush();
  assert.equal(box?.conn, c1);
});

test('an idle container whose socket closes is removed and replaced', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1);
  pool.onClose(c1); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.equal(docker.created.length, 3);
});

test('two missed health checks in a row retire an idle container', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1);
  mock.timers.tick(5000); answer(c1); // answered: counter resets
  mock.timers.tick(5000);             // missed 1
  mock.timers.tick(5000);             // missed 2
  assert.deepEqual(docker.removed, []);
  mock.timers.tick(5000); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.equal(c1.sent.filter(m => m.type === 'health').length, 3);
});

test('an idle container is replaced after its max age (30min, jittered)', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1);
  for (let t = 0; t < 30 * 60; t += 5) { mock.timers.tick(5000); answer(c1); }
  await flush();
  assert.equal(docker.removed.includes('c1'), false); // random 0.5 → exactly 30min, not yet past it
  mock.timers.tick(5000); await flush();
  assert.equal(docker.removed.includes('c1'), true);
  assert.equal(c1.closed, true);
});

test('a container that never reports in within 60s is removed and replaced', async () => {
  pool.fill(); await flush();
  const c2 = await boot(2);
  for (let t = 0; t < 65; t += 5) { mock.timers.tick(5000); answer(c2); }
  await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.ok(docker.created.length >= 3);
});

test('a container handed out is no longer the pool\'s: its close and messages are ignored', async () => {
  pool.fill(); await flush();
  const c1 = await boot(1);
  const taken = pool.take(); await flush(); answer(c1); await taken;
  pool.onClose(c1); await flush();
  mock.timers.tick(20000); await flush();
  assert.equal(docker.removed.includes('c1'), false);
});

test('docker create failure is logged and retried on the next tick', async () => {
  docker.createBrowser = async () => { throw new Error('No such image'); };
  pool.fill(); await flush();
  docker.createBrowser = fakeDocker().createBrowser.bind(docker);
  mock.timers.tick(5000); await flush();
  assert.equal(docker.created.length, 2);
});

test('maxContainers counts taken containers: no replacement until release', async () => {
  pool = createPool({ docker, makeToken: () => 'tok' + ++n, size: 1, maxContainers: 1, random: () => 0.5 });
  pool.fill(); await flush();
  const c1 = await boot(1);
  const taken = pool.take(); await flush();
  answer(c1); await taken;
  mock.timers.tick(5000); await flush(); // a health tick also refills
  assert.equal(docker.created.length, 1);
  pool.release();
  await flush();
  assert.equal(docker.created.length, 2);
});

test('maxContainers still starts one for a waiting take', async () => {
  pool = createPool({ docker, makeToken: () => 'tok' + ++n, size: 0, maxContainers: 1, random: () => 0.5 });
  pool.fill(); await flush();
  assert.equal(docker.created.length, 0);
  pool.take();
  await flush();
  assert.equal(docker.created.length, 1);
});
