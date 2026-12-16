import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';

export function fakeConn() {
  return { sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
}

let rooms, a, c;
beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  rooms = createRooms({ janus: {}, ctrlHandle: 1, docker: {}, pool: {} });
  a = fakeConn(); c = fakeConn();
  await rooms.onClientMessage(a, { type: 'join', room: 'r1', role: 'agent' });
  await rooms.onClientMessage(c, { type: 'join', room: 'r1', role: 'customer' });
});
afterEach(() => mock.timers.reset());

test('join notifies peers', () => {
  assert.deepEqual(a.sent[0], { type: 'joined', role: 'agent', peerPresent: false, published: false });
  assert.deepEqual(c.sent.at(-1), { type: 'joined', role: 'customer', peerPresent: true, published: false });
  assert.deepEqual(a.sent.at(-1), { type: 'peer-joined' });
});

test('joined tells the client what a share shows', async () => {
  const r = createRooms({ janus: {}, ctrlHandle: 1, docker: {}, pool: {}, target: 'android' });
  const x = fakeConn();
  await r.onClientMessage(x, { type: 'join', room: 'r9', role: 'customer' });
  assert.equal(x.sent[0].target, 'android');
});

test('rooms are isolated', async () => {
  const other = fakeConn();
  await rooms.onClientMessage(other, { type: 'join', room: 'r2', role: 'agent' });
  assert.deepEqual(other.sent.at(-1), { type: 'joined', role: 'agent', peerPresent: false, published: false });
  assert.equal(c.sent.some(m => m.type === 'peer-joined'), false);
});

test('messages before join are ignored', async () => {
  const x = fakeConn();
  await rooms.onClientMessage(x, { type: 'share-start' });
  assert.deepEqual(x.sent, []);
});

test('rejoin within 30s grace: no peer-left, resume does not restart the call', async () => {
  await rooms.onClientClose(c);
  mock.timers.tick(29_000);
  const c2 = fakeConn();
  const before = a.sent.length;
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer', resume: true });
  mock.timers.tick(5_000);
  assert.equal(a.sent.slice(before).some(m => m.type === 'peer-left' || m.type === 'peer-joined'), false);
});

test('fresh rejoin (page reload) tells the peer to restart the call', async () => {
  await rooms.onClientClose(c);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(a.sent.at(-1), { type: 'peer-joined' });
});

test('no rejoin within 30s: peer-left', async () => {
  await rooms.onClientClose(c);
  mock.timers.tick(30_000);
  assert.deepEqual(a.sent.at(-1), { type: 'peer-left' });
});

test('second connection for the same role replaces and closes the old one', async () => {
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.equal(c.closed, true);
  await rooms.onClientClose(c);          // old socket's close must not start a grace timer
  mock.timers.tick(30_000);
  assert.equal(a.sent.some(m => m.type === 'peer-left'), false);
});
