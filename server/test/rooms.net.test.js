import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';

// A weak line gets less picture: the shared screen's encoder and the other side's camera are slowed for it.
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
const fakeConn = () => ({ isAgent: true, sent: [], send(s) { this.sent.push(JSON.parse(s)); }, close() {} });
function fakeJanus() {
  let h = 100;
  return {
    calls: [], listeners: {},
    on(handle, fn) { this.listeners[handle] = fn; },
    async attach() { return ++h; },
    async message(handle, body, jsep) {
      this.calls.push([handle, body]);
      if (body.ptype === 'subscriber') return { data: { streams: [{ mid: '0', type: 'audio' }, { mid: '1', type: 'video' }] }, jsep: { type: 'offer', sdp: 'o' } };
      return { data: {}, ...(jsep || body.request === 'watch' ? { jsep: { type: 'answer', sdp: 'a' } } : {}) };
    },
    async trickle() {}, async detach() {},
  };
}
const AWFUL = { type: 'net', loss: 30 }, GOOD = { type: 'net', loss: 0, delay: 1 };
let rooms, janus, a, c, box, t;
const join = (conn, role, extra) => rooms.onClientMessage(conn, { type: 'join', room: 'r1', role, ...extra });
const net = async (conn, msg, times = 1) => { while (times--) { t += 1000; await rooms.onClientMessage(conn, msg); } await flush(); };
const publish = async conn => {
  await rooms.onClientMessage(conn, { type: 'call-publish', jsep: { type: 'offer', sdp: 'o' } });
  const h = janus.calls.filter(x => x[1].ptype === 'publisher').at(-1)[0];
  janus.listeners[h]({ janus: 'webrtcup' });
  await flush();
  return h;
};
const share = async () => { await rooms.onClientMessage(a, { type: 'share-start' }); await flush(); await rooms.onAgentMessage(box, { type: 'ready' }); await flush(); };
const configured = h => janus.calls.filter(x => x[0] === h && x[1].request === 'configure').map(x => x[1]);
const rates = () => box.sent.filter(m => m.type === 'bitrate').map(m => m.kbps);
const states = conn => conn.sent.filter(m => m.type === 'net-state');

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t = 0;
  janus = fakeJanus(); box = fakeConn(); a = fakeConn(); c = fakeConn();
  rooms = createRooms({ janus, ctrlHandle: 1, docker: { async removeContainer() {} }, pool: { async take() { return { id: 'c1', conn: box }; } }, now: () => t });
  await join(a, 'agent'); await join(c, 'customer');
});
afterEach(() => mock.timers.reset());

test("a weak customer: the agent's camera is slowed, not their own, and both are told", async () => {
  const [ha, hc] = [await publish(a), await publish(c)];
  await net(c, AWFUL);
  assert.deepEqual(configured(ha), [{ request: 'configure', bitrate: 250_000 }]);
  assert.deepEqual(configured(hc), []);
  assert.deepEqual(states(c), [{ type: 'net-state', self: 2, peer: 0, faceOff: false }]);
  assert.deepEqual(states(a), [{ type: 'net-state', self: 0, peer: 2, faceOff: false }]);
  await net(c, AWFUL);
  assert.equal(states(c).length, 1, 'only what changed');
});

test('the shared screen follows the weaker of the two, and comes back when both are well', async () => {
  await share();
  assert.deepEqual(rates(), []);
  await net(c, AWFUL);
  assert.deepEqual(rates(), [500]);
  await net(a, { type: 'net', loss: 8 }, 2); // one step: still better than the customer's
  assert.deepEqual(rates(), [500]);
  for (let i = 0; i < 25; i++) { await net(a, GOOD); await net(c, GOOD); }
  assert.equal(rates().at(-1), 1500);
});

test('a share started on a weak line starts slow', async () => {
  await net(c, AWFUL);
  await share();
  assert.deepEqual(rates(), [500]);
});

test('at the last step the face stops while a share is on, sound stays, and it is back after the share', async () => {
  const ha = await publish(a);
  await publish(c);
  await share();
  await net(c, AWFUL, 4);
  const sub = janus.calls.find(x => x[1].ptype === 'subscriber')[0];
  assert.deepEqual(configured(sub), [{ request: 'configure', streams: [{ mid: '1', send: false }] }]);
  assert.equal(states(c).at(-1).faceOff, true);
  await rooms.onClientMessage(a, { type: 'share-stop' }); await flush();
  assert.deepEqual(configured(sub).at(-1), { request: 'configure', streams: [{ mid: '1', send: true }] });
  assert.equal(states(c).at(-1).faceOff, false);
  assert.equal(configured(ha).at(-1).bitrate, 150_000);
});

test('a camera published again on a weak line is slowed again', async () => {
  await publish(a);
  await net(c, AWFUL);
  const again = await publish(a);
  assert.deepEqual(configured(again), [{ request: 'configure', bitrate: 250_000 }]);
});

test('reports that stop coming count as a bad line, unless the page said it went to the background', async () => {
  await publish(a);
  await net(c, GOOD);
  t += 4000; mock.timers.tick(4000); await flush();
  assert.equal(states(c).at(-1).self, 3);
  await net(a, { type: 'net', off: true });
  t += 60000; mock.timers.tick(20000); await flush();
  assert.equal(states(a).at(-1).self, 0);
});

test('a page loaded again starts well; only its socket coming back keeps the step', async () => {
  await net(c, AWFUL);
  const again = fakeConn();
  await join(again, 'customer', { resume: true });
  assert.deepEqual(states(again), [{ type: 'net-state', self: 2, peer: 0, faceOff: false }]);
  const fresh = fakeConn();
  await join(fresh, 'customer');
  await flush();
  assert.equal(states(a).at(-1).peer, 0);
});
