import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';

export function fakeConn() {
  return { isAgent: true, sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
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

test('rooms are isolated', async () => {
  const other = fakeConn();
  await rooms.onClientMessage(other, { type: 'join', room: 'r2', role: 'agent' });
  assert.deepEqual(other.sent.at(-1), { type: 'joined', role: 'agent', peerPresent: false, published: false });
  assert.equal(c.sent.some(m => m.type === 'peer-joined'), false);
});

test('an agent has to be logged in: without it no room is opened', async () => {
  const x = Object.assign(fakeConn(), { isAgent: false });
  await rooms.onClientMessage(x, { type: 'join', room: 'r1', role: 'agent' });
  assert.deepEqual(x.sent, [{ type: 'login-required' }]);
  assert.equal(a.closed, false, 'the real agent stays');
  await rooms.onClientMessage(x, { type: 'join', room: 'r9', role: 'agent' });
  await rooms.onClientMessage(x, { type: 'share-start' });
  const cu = fakeConn();
  await rooms.onClientMessage(cu, { type: 'join', room: 'r9', role: 'customer' });
  assert.deepEqual(cu.sent, [{ type: 'no-room' }]);
});

test('a customer only gets into a room an agent has opened, and may ask again on the same connection', async () => {
  const cu = Object.assign(fakeConn(), { isAgent: false }), ag = fakeConn();
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  assert.deepEqual(cu.sent, [{ type: 'no-room' }]);
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  assert.equal(cu.sent.at(-1).type, 'joined');
});

test('a finished room stays closed for its old link; one whose agent is briefly away does not', async () => {
  await rooms.onClientClose(a);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.equal(c2.sent.at(-1).type, 'joined');
  mock.timers.tick(30_000);
  await rooms.onClientMessage(c2, { type: 'leave' });
  const c3 = fakeConn();
  await rooms.onClientMessage(c3, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(c3.sent, [{ type: 'no-room' }]);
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

test('leave: the peer is told at once, and the closing socket does not count again', async () => {
  await rooms.onClientMessage(c, { type: 'leave' });
  assert.deepEqual(a.sent.at(-1), { type: 'peer-left' });
  const n = a.sent.length;
  await rooms.onClientClose(c);
  mock.timers.tick(30_000);
  assert.equal(a.sent.length, n);
  const c2 = fakeConn(); // they can come back
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(a.sent.at(-1), { type: 'peer-joined' });
});
