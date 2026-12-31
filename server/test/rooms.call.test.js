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
      if (body.request === 'join' && body.ptype === 'subscriber') return { data: { videoroom: 'attached', streams: [{ mid: '0', type: 'audio' }, { mid: '1', type: 'video' }] }, jsep: { type: 'offer', sdp: `sub-offer-${body.streams[0].feed}` } };
      if (body.request === 'switch') return { data: { videoroom: 'event', switched: 'ok', changes: this.noSwitch ? 0 : 1 } };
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
  assert.equal(create[2].publishers, 6); // each side: camera, input, the phone's screen
  assert.equal(create[2].bitrate, 1_000_000);
  assert.deepEqual([create[2].videocodec, create[2].h264_profile], ['h264', '42e01f'], 'one format for faces and screens: Janus switches between no others');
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

test('call-again: whoever did not get the other side is offered it anew; the other one keeps theirs', async () => {
  await rooms.onClientMessage(c, { type: 'call-again' }); // nothing to see yet
  assert.equal(of(c, 'call-offer').length, 0);
  await publishBoth();
  const feedA = janus.calls.filter(x => x[2]?.ptype === 'publisher')[0][2].id, old = subHandleOf(feedA);
  await rooms.onClientMessage(c, { type: 'call-again' });
  assert.deepEqual([of(c, 'call-offer').length, of(a, 'call-offer').length], [2, 1]);
  assert.deepEqual(janus.calls.filter(x => x[0] === 'detach').at(-1), ['detach', old]);
  await rooms.onClientMessage(c, { type: 'call-ice', target: 'sub', candidate: null });
  assert.notEqual(janus.calls.at(-1)[1], old);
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

// the app sends the phone's screen on a connection of its own; the voice stays on the call's
const PUB = { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\n' };
const feedOf = handle => janus.calls.find(x => x[0] === 'message' && x[1] === handle && x[2].ptype === 'publisher')[2].id;
const watched = () => janus.calls.filter(x => x[2]?.ptype === 'subscriber').at(-1)[2].streams;
const screenUp = async conn => {
  await rooms.onClientMessage(conn, { type: 'screen-publish', n: 3, jsep: OFFER });
  const h = lastPub(); janus.up(h); await flush(); return h;
};

test('a phone\'s screen: the other side gets it with the voice of the call, and the face again afterwards', async () => {
  for (const conn of [a, c]) { await rooms.onClientMessage(conn, { type: 'call-publish', jsep: PUB }); janus.up(lastPub()); await flush(); }
  const face = feedOf(lastPub());
  await rooms.onClientMessage(c, { type: 'screen-publish', n: 3, jsep: { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\n' } });
  assert.deepEqual(of(c, 'screen-answer'), [{ type: 'screen-answer', n: 3, jsep: { type: 'answer', sdp: 'pub-answer' } }]);
  assert.equal(of(a, 'peer-screen').length, 0, 'not before it is really there');
  const h = lastPub(); janus.up(h); await flush();
  assert.deepEqual(of(a, 'peer-screen'), [{ type: 'peer-screen', on: true, app: true }], 'the app draws the marks on that screen itself');
  assert.equal(of(c, 'peer-screen').length, 0);
  const sub = janus.calls.filter(x => x[2]?.ptype === 'subscriber' && x[2].streams[0].feed === face).at(-1)[1], offers = of(a, 'call-offer').length;
  assert.deepEqual(requests(janus, 'switch').map(x => [x[1], x[2].streams]), [[sub, [{ feed: feedOf(h), mid: '0', sub_mid: '1' }]]], 'only the picture changes: the voice goes on');
  assert.equal(janus.calls.filter(x => x[1] === h && x[2]?.request === 'configure').at(-1)[2].bitrate, 1_500_000);
  await rooms.onClientMessage(c, { type: 'call-ice', target: 'screen', candidate: null });
  assert.deepEqual(janus.calls.at(-1), ['trickle', h, null]);
  await rooms.onClientMessage(c, { type: 'screen', on: false }); await flush();
  assert.deepEqual(of(a, 'peer-screen').map(m => m.on), [true, false]);
  assert.deepEqual(requests(janus, 'switch').at(-1)[2].streams, [{ feed: face, mid: '1', sub_mid: '1' }]);
  const at = f => janus.calls.findLastIndex(f);
  assert.ok(at(x => x[0] === 'detach' && x[1] === h) > at(x => x[2]?.request === 'switch'), 'gone only after nobody looks at it');
  assert.equal(of(a, 'call-offer').length, offers, 'the same connection all along');
  assert.ok(!janus.calls.some(x => x[0] === 'detach' && x[1] === sub));
});

test('a phone\'s screen whose picture cannot be switched, or that is gone already: a new connection, as before', async () => {
  const both = async () => { for (const conn of [a, c]) { await rooms.onClientMessage(conn, { type: 'call-publish', jsep: PUB }); janus.up(lastPub()); await flush(); } };
  const SCREEN = { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\n' };
  const show = async () => { await rooms.onClientMessage(c, { type: 'screen-publish', n: 3, jsep: SCREEN }); const h = lastPub(); janus.up(h); await flush(); return h; };
  await both();
  const face = feedOf(lastPub());
  janus.noSwitch = true;
  const h = await show();
  assert.deepEqual(watched(), [{ feed: face, mid: '0' }, { feed: feedOf(h) }]);
  janus.noSwitch = false;
  janus.listeners[h]({ janus: 'hangup', sender: h }); // older apps close it before they say so
  await rooms.onClientMessage(c, { type: 'screen', on: false }); await flush();
  assert.deepEqual(watched(), [{ feed: face }]);
});

test('a phone\'s screen: a page loaded again ends it, a connection made anew takes its place', async () => {
  await publishBoth();
  const first = await screenUp(a), second = await screenUp(a);
  assert.ok(janus.calls.some(x => x[0] === 'detach' && x[1] === first));
  assert.equal(watched().at(-1).feed, feedOf(second));
  assert.deepEqual(of(c, 'peer-screen').map(m => m.on), [true]);
  await rooms.onClientMessage(fakeConn(), { type: 'join', room: 'r1', role: 'agent' }); await flush();
  assert.ok(janus.calls.some(x => x[0] === 'detach' && x[1] === second));
  assert.deepEqual(of(c, 'peer-screen').map(m => m.on), [true, false]);
});

// ---- what the other side allowed its page to use ----
const media = (asking, audio, video) => ({ type: 'my-media', asking, audio, video });
test('camera and microphone being asked for, or refused: the other side is told, also when it comes in later', async () => {
  await rooms.onClientMessage(c, media(true, false, false));
  assert.deepEqual(of(a, 'peer-media').at(-1), { type: 'peer-media', asking: true, audio: false, video: false });
  await rooms.onClientMessage(c, media(false, true, false));
  const again = fakeConn();
  await rooms.onClientMessage(again, { type: 'join', room: 'r1', role: 'agent' });
  assert.deepEqual(of(again, 'peer-media'), [{ type: 'peer-media', asking: false, audio: true, video: false }]);
  await rooms.onClientMessage(fakeConn(), media(true, false, false)); // not in a room
});

test('someone about to show their screen, or thinking better of it: the other side is told', async () => {
  await rooms.onClientMessage(c, { type: 'screen-asking', on: true });
  await rooms.onClientMessage(c, { type: 'screen-asking', on: false });
  assert.deepEqual(of(a, 'peer-screen-asking').map(m => m.on), [true, false]);
});

const joinsOf = () => janus.calls.filter(x => x[0] === 'message' && x[2].ptype === 'subscriber').at(-1)?.[2].streams;
test('the phone\'s screen is seen without its microphone, and without anything else from it', async () => {
  const say = sdp => ({ type: 'call-publish', jsep: { type: 'offer', sdp } });
  const screen = async () => { await rooms.onClientMessage(c, { type: 'screen-publish', n: 1, jsep: OFFER }); const h = lastPub(); janus.up(h); await flush(); return janus.calls.filter(x => x[0] === 'message' && x[2].ptype === 'publisher').at(-1)[2].id; };
  assert.deepEqual(joinsOf(), undefined);
  const alone = await screen();
  assert.deepEqual(joinsOf(), [{ feed: alone }]);
  await rooms.onClientMessage(c, say('v=0\r\nm=video 9\r\na=mid:0')); janus.up(lastPub()); await flush();
  assert.deepEqual(joinsOf(), [{ feed: alone }], 'a camera without a voice adds nothing');
});

test('a phone that shows no marks: the other side is told with the screen, and when that changes meanwhile', async () => {
  await publishBoth();
  await rooms.onClientMessage(c, { type: 'screen-marks', on: false });
  assert.equal(of(a, 'peer-screen').length, 0);
  await screenUp(c);
  await rooms.onClientMessage(c, { type: 'screen-marks', on: false });
  await rooms.onClientMessage(c, { type: 'screen-marks', on: true });
  assert.deepEqual(of(a, 'peer-screen'), [{ type: 'peer-screen', on: true, app: true, marks: false }, { type: 'peer-screen', on: true, app: true }]);
  await rooms.onClientMessage(c, { type: 'screen-marks', on: false });
  await rooms.onClientMessage(c, { type: 'screen', on: false }); await flush();
  assert.deepEqual(of(a, 'peer-screen').at(-1), { type: 'peer-screen', on: false, app: false });
});
