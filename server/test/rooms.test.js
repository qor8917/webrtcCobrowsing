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
  assert.deepEqual(c3.sent, [{ type: 'ended' }]);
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

test('either side leaves: over for the other too, who is told once, and the room does not open again', async () => {
  for (const [id, goes] of [['e1', 'agent'], ['e2', 'customer']]) {
    const conns = { agent: fakeConn(), customer: fakeConn() }, stays = goes === 'agent' ? 'customer' : 'agent';
    for (const role of ['agent', 'customer']) await rooms.onClientMessage(conns[role], { type: 'join', room: id, role });
    await rooms.onClientMessage(conns[goes], { type: 'leave' });
    assert.deepEqual(conns[stays].sent.at(-1), { type: 'ended' }, goes);
    const n = conns[stays].sent.length;
    for (const role of ['agent', 'customer']) await rooms.onClientClose(conns[role]);
    mock.timers.tick(31_000);
    assert.equal(conns[stays].sent.length, n);
    assert.equal(rooms.isOpen(id), false);
    assert.equal(rooms.isOver(id), true);
    for (const role of ['agent', 'customer']) for (const resume of [true, undefined]) { // cut off meanwhile, or loaded again
      const back = fakeConn();
      await rooms.onClientMessage(back, { type: 'join', room: id, role, resume });
      assert.deepEqual(back.sent, [{ type: 'ended' }], role);
    }
    assert.equal(rooms.isOpen(id), false);
  }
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
  assert.deepEqual(other.sent.at(-1), { type: 'ended' }, 'nor after they left');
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

// back from a screen share a phone's camera may send nothing for a while: a face standing still looks like a broken call
test('the other side is told while a face does not come, but not when a screen, an absence or no camera explains it', async () => {
  const media = o => ({ type: 'media', hidden: false, camera: 'live', sending: true, receiving: true, playing: true, self: true, ...o });
  const still = () => a.sent.filter(m => m.type === 'peer-still').map(m => m.still);
  const has = video => rooms.onClientMessage(c, { type: 'my-media', asking: false, audio: true, video });
  await rooms.onClientMessage(c, media({ sending: false }));
  assert.deepEqual(still(), [], 'no camera allowed yet');
  await has(true);
  assert.deepEqual(still(), [true]);
  await rooms.onClientMessage(c, media({ sending: false, hidden: true }));
  assert.deepEqual(still(), [true, false], 'away says it');
  await rooms.onClientMessage(c, { type: 'screen', on: true });
  await rooms.onClientMessage(c, media({ sending: false }));
  assert.deepEqual(still(), [true, false], 'their screen is what is looked at');
  await rooms.onClientMessage(c, { type: 'screen', on: false });
  assert.deepEqual(still(), [true, false, true]);
  await rooms.onClientMessage(c, media());
  assert.deepEqual(still(), [true, false, true, false]);
  await rooms.onClientMessage(c, media({ sending: false, camera: 'off' }));
  assert.equal(still().length, 4, 'turned off by the person');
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

test('a room is open until one of them presses leave', async () => {
  assert.equal(rooms.isOpen('nowhere'), false);
  assert.equal(rooms.isOpen('r1'), true);
  await rooms.onClientMessage(a, { type: 'leave' });
  assert.equal(rooms.isOpen('r1'), false);
});

test('a call goes on while its two only lost sight of the page; ended from outside, the other one is told', async () => {
  assert.equal(rooms.isOngoing('nowhere'), false);
  await rooms.onClientClose(c);
  mock.timers.tick(30_000); await new Promise(r => setImmediate(r));
  assert.equal(rooms.isOngoing('r1'), true);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  await rooms.hangUp('r1', 'agent');
  assert.equal(a.closed, true, 'their page still open somewhere goes out too');
  assert.equal(rooms.isOngoing('r1'), false);
  assert.equal(rooms.isOpen('r1'), false);
  assert.deepEqual(c2.sent.at(-1), { type: 'ended' });
  await rooms.hangUp('r1', 'agent');
});

test('ended from the list while the other one is briefly away: over as well', async () => {
  await rooms.onClientClose(a);
  await rooms.hangUp('r1', 'customer');
  assert.equal(rooms.isOver('r1'), true);
  mock.timers.tick(31_000);
  assert.equal(rooms.isOpen('r1'), false);
});

test('the agent shows their own screen: the customer is told, also when they come in later, and it ends with the agent\'s page', async () => {
  const told = conn => conn.sent.filter(m => m.type === 'peer-screen').map(m => m.on);
  await rooms.onClientMessage(a, { type: 'screen', on: true });
  await rooms.onClientMessage(a, { type: 'screen', on: true });
  assert.deepEqual(told(c), [true]);
  assert.equal(c.sent.at(-1).app, false, 'from a computer: nothing draws there');
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  assert.deepEqual(told(c2), [true]);
  await rooms.onClientMessage(a, { type: 'screen', on: false });
  assert.deepEqual(told(c2), [true, false]);
  await rooms.onClientMessage(a, { type: 'screen', on: true });
  await rooms.onClientMessage(fakeConn(), { type: 'join', room: 'r1', role: 'agent' }); // the page was loaded again: its camera now
  assert.deepEqual(told(c2), [true, false, true, false]);
});

test('inCall: 혼자 있으면 false, 둘이면 true, 끝나면 false', async () => {
  const r = createRooms({ janus: {}, ctrlHandle: 1, docker: {}, pool: {} }), ag = fakeConn(), cu = fakeConn();
  assert.equal(r.inCall(), false);
  await r.onClientMessage(ag, { type: 'join', room: 'r1', role: 'agent' });
  assert.equal(r.inCall(), false);
  await r.onClientMessage(cu, { type: 'join', room: 'r1', role: 'customer' });
  assert.equal(r.inCall(), true);
  await r.onClientMessage(cu, { type: 'leave' });
  assert.equal(r.inCall(), false);
});

test('inCall: 연결이 끊긴 사람은 기다리는 30초 동안 통화 중이다', async () => {
  await rooms.onClientClose(c);
  mock.timers.tick(29_000);
  assert.equal(rooms.inCall(), true);
  mock.timers.tick(1_000);
  assert.equal(rooms.inCall(), false);
});

test('inCall: 상담사 혼자 켠 공유도 끌 때까지 통화 중이다', async () => {
  const r = createRooms({ janus: { message: async () => ({}) }, ctrlHandle: 1, docker: { removeContainer: async () => {} }, pool: { take: async () => ({ id: 'c1', conn: fakeConn() }) } }), ag = fakeConn();
  await r.onClientMessage(ag, { type: 'join', room: 'r1', role: 'agent' });
  await r.onClientMessage(ag, { type: 'share-start' });
  assert.equal(r.inCall(), true);
  await r.onClientMessage(ag, { type: 'share-stop' });
  assert.equal(r.inCall(), false);
});
