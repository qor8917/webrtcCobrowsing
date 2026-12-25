import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';

// The 1:1 call goes through the Janus VideoRoom plugin: each side publishes its camera and subscribes to the other's.
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
function fakeConn() {
  return { isAgent: true, sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
}
function fakeJanus() {
  let h = 100;
  return {
    calls: [], plugins: {}, listeners: {},
    on(handle, fn) { this.listeners[handle] = fn; },
    // Janus says a publisher's WebRTC media is up; only then can others subscribe to its feed
    up(handle) { this.listeners[handle]?.({ janus: 'webrtcup', sender: handle }); },
    async attach(plugin) { const id = ++h; this.plugins[id] = plugin; this.calls.push(['attach', plugin, id]); return id; },
    async message(handle, body, jsep) {
      this.calls.push(['message', handle, body, ...(jsep ? [jsep] : [])]);
      if (body.request === 'publish') return { data: { videoroom: 'event', configured: 'ok' }, jsep: { type: 'answer', sdp: 'pub-answer' } };
      if (body.request === 'join' && body.ptype === 'subscriber') return { data: { videoroom: 'attached' }, jsep: { type: 'offer', sdp: `sub-offer-${body.streams[0].feed}` } };
      return { data: {} };
    },
    async trickle(handle, c) { this.calls.push(['trickle', handle, c]); },
    async detach(handle) { this.calls.push(['detach', handle]); },
  };
}
const OFFER = { type: 'offer', sdp: 'o' };
const of = (conn, type) => conn.sent.filter(m => m.type === type);
const requests = (janus, request) => janus.calls.filter(c => c[0] === 'message' && c[2].request === request);

let rooms, janus, a, c;
beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  janus = fakeJanus();
  rooms = createRooms({ janus, ctrlHandle: 1, docker: {}, pool: {} });
  a = fakeConn(); c = fakeConn();
  await rooms.onClientMessage(a, { type: 'join', room: 'r1', role: 'agent' });
  await rooms.onClientMessage(c, { type: 'join', room: 'r1', role: 'customer' });
});
afterEach(() => mock.timers.reset());

const lastPub = () => janus.calls.filter(x => x[0] === 'message' && x[2].ptype === 'publisher').at(-1)[1];
const publishUp = async conn => {
  await rooms.onClientMessage(conn, { type: 'call-publish', jsep: OFFER });
  janus.up(lastPub()); await flush();
};
const publishBoth = async () => { await publishUp(a); await publishUp(c); };
const pubHandle = feedIdx => janus.calls.filter(x => x[0] === 'message' && x[2].ptype === 'publisher')[feedIdx][1];
const subHandleOf = feed => janus.calls.find(x => x[0] === 'message' && x[2].ptype === 'subscriber' && x[2].streams[0].feed === feed)[1];

test('a fresh join is told it has not published yet', () => {
  assert.equal(a.sent[0].published, false);
  assert.equal(c.sent.at(-1).published, false);
});

test('call-publish: one VideoRoom per room, a publisher handle, and the answer back to the sender', async () => {
  await rooms.onClientMessage(a, { type: 'call-publish', jsep: OFFER });
  const [create] = requests(janus, 'create');
  assert.equal(janus.plugins[create[1]], 'janus.plugin.videoroom');
  assert.equal(create[2].publishers, 4);
  assert.equal(create[2].bitrate, 1_000_000);
  const [join] = janus.calls.filter(x => x[2]?.ptype === 'publisher');
  assert.equal(join[2].room, create[2].room);
  const [publish] = requests(janus, 'publish');
  assert.deepEqual(publish[3], OFFER);
  assert.deepEqual(of(a, 'call-pub-answer'), [{ type: 'call-pub-answer', jsep: { type: 'answer', sdp: 'pub-answer' } }]);
  await rooms.onClientMessage(c, { type: 'call-publish', jsep: OFFER });
  assert.equal(requests(janus, 'create').length, 1);
});

test('a feed is offered to the other side only once its media is up (webrtcup), not at publish time', async () => {
  await rooms.onClientMessage(a, { type: 'call-publish', jsep: OFFER });
  assert.equal(of(c, 'call-offer').length, 0);
  janus.up(lastPub()); await flush();
  assert.equal(of(c, 'call-offer').length, 1);
});

test('once both published, each side gets exactly one offer for the other side\'s feed', async () => {
  await publishBoth();
  const feedA = janus.calls.filter(x => x[2]?.ptype === 'publisher')[0][2].id;
  const feedC = janus.calls.filter(x => x[2]?.ptype === 'publisher')[1][2].id;
  assert.deepEqual(of(a, 'call-offer'), [{ type: 'call-offer', jsep: { type: 'offer', sdp: `sub-offer-${feedC}` } }]);
  assert.deepEqual(of(c, 'call-offer'), [{ type: 'call-offer', jsep: { type: 'offer', sdp: `sub-offer-${feedA}` } }]);
});

test('call-answer starts the viewer\'s subscription; call-ice reaches the right handle', async () => {
  await publishBoth();
  const feedA = janus.calls.filter(x => x[2]?.ptype === 'publisher')[0][2].id;
  const answer = { type: 'answer', sdp: 'a' };
  await rooms.onClientMessage(c, { type: 'call-answer', jsep: answer });
  assert.deepEqual(janus.calls.at(-1), ['message', subHandleOf(feedA), { request: 'start' }, answer]);
  await rooms.onClientMessage(c, { type: 'call-ice', target: 'sub', candidate: { candidate: 'x' } });
  assert.deepEqual(janus.calls.at(-1), ['trickle', subHandleOf(feedA), { candidate: 'x' }]);
  await rooms.onClientMessage(c, { type: 'call-ice', target: 'pub', candidate: null });
  assert.deepEqual(janus.calls.at(-1), ['trickle', pubHandle(1), null]);
});

test('socket-only reconnect keeps the media: published stays true, nothing renegotiated', async () => {
  await publishBoth();
  await rooms.onClientClose(c);
  const before = janus.calls.length;
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer', resume: true });
  assert.equal(c2.sent.at(-1).published, true);
  assert.equal(janus.calls.length, before);
});

test('page reload: the old publisher and both subscriptions to it are dropped, then rebuilt on republish', async () => {
  await publishBoth();
  const oldPubC = pubHandle(1);
  const feedA = janus.calls.filter(x => x[2]?.ptype === 'publisher')[0][2].id;
  const oldSubC = subHandleOf(feedA);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer' });
  const detached = janus.calls.filter(x => x[0] === 'detach').map(x => x[1]);
  assert.ok(detached.includes(oldPubC) && detached.includes(oldSubC));
  assert.equal(detached.length, 3); // + the agent's subscription to the old customer feed
  assert.equal(c2.sent.find(m => m.type === 'joined').published, false);
  const offersBefore = of(a, 'call-offer').length;
  await publishUp(c2);
  assert.equal(of(a, 'call-offer').length, offersBefore + 1);
  assert.equal(of(c2, 'call-offer').length, 1);
});

test('a peer away (grace) when the other publishes subscribes when it comes back', async () => {
  await publishUp(c);
  await rooms.onClientClose(a);
  await publishUp(c); // e.g. customer republished meanwhile
  const a2 = fakeConn();
  await rooms.onClientMessage(a2, { type: 'join', room: 'r1', role: 'agent', resume: true });
  await flush();
  assert.equal(of(a2, 'call-offer').length, 1);
});

test('grace expiry drops that side\'s handles; the VideoRoom goes when nobody came back', async () => {
  await publishBoth();
  const room = requests(janus, 'create')[0][2].room;
  await rooms.onClientClose(c);
  mock.timers.tick(30_000); await flush();
  assert.ok(janus.calls.some(x => x[0] === 'detach' && x[1] === pubHandle(1)));
  assert.equal(requests(janus, 'destroy').length, 0);
  await rooms.onClientClose(a);
  mock.timers.tick(30_000); await flush();
  assert.equal(requests(janus, 'destroy').length, 0, 'still open for them');
  mock.timers.tick(30 * 60_000); await flush();
  const [destroy] = requests(janus, 'destroy');
  assert.equal(destroy[2].room, room);
});

test('a VideoRoom left in Janus by an earlier server process (same id) is replaced, and the call still starts', async () => {
  const message = janus.message.bind(janus);
  let stale = true;
  janus.message = async (h, body, jsep) => {
    if (body.request === 'create' && stale) { janus.calls.push(['message', h, body]); throw new Error(`janus plugin error 427: Room ${body.room} already exists`); }
    if (body.request === 'destroy') stale = false;
    return message(h, body, jsep);
  };
  await rooms.onClientMessage(a, { type: 'call-publish', jsep: OFFER });
  assert.deepEqual(requests(janus, 'destroy').map(x => x[2].room), [requests(janus, 'create')[0][2].room]);
  assert.equal(requests(janus, 'create').length, 2);
  assert.equal(of(a, 'call-pub-answer').length, 1);
});

test('an answer says which offer it is for', async () => {
  await rooms.onClientMessage(a, { type: 'call-publish', n: 7, jsep: OFFER });
  await rooms.onClientMessage(a, { type: 'input-publish', n: 3, jsep: OFFER });
  assert.deepEqual(of(a, 'call-pub-answer').map(m => m.n), [7]);
});
