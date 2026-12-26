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
  assert.equal(c2.sent.at(0).type, 'joined');
  mock.timers.tick(30_000);
  await rooms.onClientMessage(c2, { type: 'leave' });
  const c3 = fakeConn();
  await rooms.onClientMessage(c3, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(c3.sent, [{ type: 'no-room' }]);
});

// on a phone, going to the messenger to send the link cuts the agent's page off the server
test('an agent whose page went to the background keeps the room open for the customer to come in', async () => {
  const ag = fakeConn(), cu = fakeConn(), back = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  await rooms.onClientClose(ag);
  mock.timers.tick(30_000);
  await new Promise(setImmediate);
  mock.timers.tick(5 * 60_000);
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  assert.deepEqual(cu.sent, [{ type: 'joined', role: 'customer', peerPresent: false, published: false }]);
  await rooms.onClientMessage(back, { type: 'join', room: 'r2', role: 'agent', resume: true });
  assert.deepEqual(back.sent[0], { type: 'joined', role: 'agent', peerPresent: true, published: false });
  assert.deepEqual(cu.sent.at(-1), { type: 'peer-joined' });
  mock.timers.tick(60 * 60_000);
  assert.equal(back.closed, false);
  const again = fakeConn();
  await rooms.onClientMessage(again, { type: 'join', room: 'r2', role: 'customer' });
  assert.equal(again.sent[0].type, 'joined', 'the clock stopped when someone came in');
});

test('a room nobody comes back to is closed after half an hour', async () => {
  const ag = fakeConn(), cu = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  await rooms.onClientClose(ag);
  mock.timers.tick(30_000);
  await new Promise(setImmediate);
  mock.timers.tick(30 * 60_000);
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  assert.deepEqual(cu.sent, [{ type: 'no-room' }]);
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

test('an invite link is for the first browser that opens it; the customer comes back with theirs', async () => {
  const guest = id => Object.assign(fakeConn(), { guest: id }), join = c => rooms.onClientMessage(c, { type: 'join', room: 'g1', role: 'customer' });
  await rooms.onClientMessage(fakeConn(), { type: 'join', room: 'g1', role: 'agent' });
  const mine = guest('one'), other = guest('two');
  await join(mine);
  assert.equal(mine.sent.at(0).type, 'joined');
  await join(other);
  assert.deepEqual(other.sent, [{ type: 'taken' }]);
  await rooms.onClientMessage(other, { type: 'private', on: false });
  await rooms.onClientClose(other);
  assert.ok(!mine.closed, 'still in');
  const reload = guest('one');
  await join(reload);
  assert.equal(reload.sent.at(0).type, 'joined');
  await rooms.onClientMessage(reload, { type: 'leave' });
  await join(other);
  assert.deepEqual(other.sent.at(-1), { type: 'taken' }, 'nor after they left');
});

// a picture standing still looks broken: the other side is told that the person went to another app
test('the other side is told when someone leaves the page for another app, and when they are back', async () => {
  const media = hidden => ({ type: 'media', hidden, camera: 'live', sending: true, receiving: true, playing: true, self: true });
  const away = x => x.sent.filter(m => m.type === 'peer-away').map(m => m.away);
  await rooms.onClientMessage(c, media(false));
  assert.deepEqual(away(a), [], 'nothing new');
  await rooms.onClientMessage(c, media(true));
  await rooms.onClientMessage(c, media(true));
  assert.deepEqual(away(a), [true]);
  await rooms.onClientMessage(c, media(false));
  assert.deepEqual(away(a), [true, false]);
  assert.deepEqual(away(c), []);
});

test('an in-app browser cuts the connection at once: away too, also for who comes in meanwhile; back on joining', async () => {
  const away = x => x.sent.filter(m => m.type === 'peer-away').map(m => m.away);
  await rooms.onClientClose(a);
  assert.deepEqual(away(c), [true]);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(away(c2), [true]);
  await rooms.onClientMessage(fakeConn(), { type: 'join', room: 'r1', role: 'agent', resume: true });
  assert.deepEqual(away(c2), [true, false]);
});

test('who is in a room right now (a phone call to them is then answered with busy)', async () => {
  assert.equal(rooms.occupied('r1', 'agent'), true);
  assert.equal(rooms.occupied('nowhere', 'agent'), false);
  await rooms.onClientMessage(a, { type: 'leave' });
  assert.equal(rooms.occupied('r1', 'agent'), false);
});
