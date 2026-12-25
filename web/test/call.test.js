import { test } from 'node:test';
import assert from 'node:assert/strict';

// minimal browser globals for call.js's connect()
class FakeWS {
  static last;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeWS.last = this; }
  send(s) { this.sent.push(JSON.parse(s)); }
  open() { this.readyState = 1; this.onopen(); }
  deliver(m) { this.onmessage({ data: JSON.stringify(m) }); }
}
globalThis.WebSocket = FakeWS;
globalThis.location = { host: 'h:8443' };
const { connect, playRemote, askTapToUnmute, capVideoBitrate, MAX_VIDEO_BPS, startCall } = await import('../call.js');
const flush = () => new Promise(r => setTimeout(r, 10));

test('messages that arrive before the call is ready wait for it (camera permission prompt)', async () => {
  const got = [];
  const sock = connect({ room: 'r', role: 'customer', onMessage: m => { got.push(m.type); } });
  let ready;
  sock.hold(new Promise(r => { ready = r; }));
  FakeWS.last.open();
  FakeWS.last.deliver({ type: 'joined' });
  FakeWS.last.deliver({ type: 'call-offer', jsep: { type: 'offer', sdp: 'o' } });
  await flush();
  assert.deepEqual(got, []);
  ready();
  await flush();
  assert.deepEqual(got, ['joined', 'call-offer']);
});

test('join is sent on open, with resume on reconnect', async () => {
  connect({ room: 'r', role: 'agent', onMessage: () => {} });
  const ws = FakeWS.last;
  ws.open();
  assert.deepEqual(ws.sent[0], { type: 'join', room: 'r', role: 'agent' });
});

test('a room not open yet (or finished): the page is told, and asks again every 3 seconds on the same connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got = [];
  connect({ room: 'r', role: 'customer', onMessage: m => { got.push(m.type); } });
  const ws = FakeWS.last;
  ws.open();
  ws.deliver({ type: 'no-room' });
  t.mock.timers.tick(2900);
  assert.equal(ws.sent.length, 1);
  t.mock.timers.tick(200);
  assert.deepEqual(ws.sent[1], { type: 'join', room: 'r', role: 'customer' });
  ws.deliver({ type: 'no-room' });
  ws.readyState = 3; // the connection went away meanwhile: reopening joins by itself
  t.mock.timers.tick(3100);
  assert.equal(ws.sent.length, 2);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.deepEqual(got, ['no-room', 'no-room']);
});

function fakeVideo({ allowSound }) {
  return { muted: false, playing: false,
    play() { if (!this.muted && !allowSound) return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
             this.playing = true; return Promise.resolve(); } };
}

test('remote video plays with sound when autoplay allows it', async () => {
  const v = fakeVideo({ allowSound: true });
  let asked = false;
  await playRemote(v, () => { asked = true; });
  assert.deepEqual([v.playing, v.muted, asked], [true, false, false]);
});

test('autoplay with sound blocked: the face still shows (muted) and the user is asked for a tap to unmute', async () => {
  const v = fakeVideo({ allowSound: false });
  let unmute;
  await playRemote(v, fn => { unmute = fn; });
  assert.deepEqual([v.playing, v.muted], [true, true]);
  v.playing = false;
  await unmute();   // runs inside the user's tap
  assert.equal(v.muted, false);
});

test('call video is capped under 1Mbps (audio untouched)', async () => {
  const sender = kind => ({ track: { kind }, params: { encodings: [{ active: true }] },
    getParameters() { return structuredClone(this.params); }, async setParameters(p) { this.params = p; } });
  const v = sender('video'), a = sender('audio');
  await capVideoBitrate({ getSenders: () => [v, a] });
  assert.equal(MAX_VIDEO_BPS, 1_000_000);
  assert.deepEqual(v.params.encodings, [{ active: true, maxBitrate: 1_000_000 }]);
  assert.deepEqual(a.params.encodings, [{ active: true }]);
});

test('the mic and camera buttons each switch only their own track', async () => {
  const { toggleTrack } = await import('../call.js');
  const audio = { kind: 'audio', enabled: true }, video = { kind: 'video', enabled: true };
  const stream = { getTracks: () => [audio, video] };
  assert.equal(toggleTrack(stream, 'audio'), false);
  assert.equal(audio.enabled, false);
  assert.equal(video.enabled, true);
  assert.equal(toggleTrack(stream, 'audio'), true);
  assert.equal(audio.enabled, true);
  assert.equal(toggleTrack(stream, 'video'), false);
  assert.deepEqual([audio.enabled, video.enabled], [true, false]);
});

// ---- the call through Janus: a send-only "pub" connection and a receive-only "sub" connection ----
class FakePC {
  static all = [];
  constructor() { this.transceivers = []; this.closed = false; this.remote = null; FakePC.all.push(this); }
  addTransceiver(track, init) { this.transceivers.push({ kind: track.kind, direction: init.direction }); }
  getSenders() { return []; }
  async createOffer() { return { type: 'offer', sdp: 'local-offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'local-answer' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() { this.closed = true; }
}
globalThis.RTCPeerConnection = FakePC;
globalThis.MediaStream = class { constructor() { this.tracks = []; } addTrack(t) { this.tracks.push(t); } };
const tracks = [{ kind: 'audio' }, { kind: 'video' }];
globalThis.navigator = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) } };

async function call() {
  FakePC.all = [];
  const sent = [];
  const remoteVideo = { srcObject: null, play: async () => {}, classList: { add() {}, remove() {} } };
  const c = await startCall({ send: m => sent.push(m), localVideo: {}, remoteVideo });
  return { c, sent, remoteVideo };
}

test('a fresh join publishes the camera send-only to Janus', async () => {
  const { c, sent } = await call();
  await c.onMessage({ type: 'joined', published: false });
  assert.deepEqual(FakePC.all[0].transceivers, [{ kind: 'audio', direction: 'sendonly' }, { kind: 'video', direction: 'sendonly' }]);
  assert.deepEqual(sent, [{ type: 'call-publish', jsep: { type: 'offer', sdp: 'local-offer' } }]);
  await c.onMessage({ type: 'call-pub-answer', jsep: { type: 'answer', sdp: 'janus' } });
  assert.deepEqual(FakePC.all[0].remote, { type: 'answer', sdp: 'janus' });
});

test('a socket-only reconnect (already published) does not publish again', async () => {
  const { c, sent } = await call();
  await c.onMessage({ type: 'joined', published: true });
  assert.deepEqual(sent, []);
});

test('the other side\'s feed: answer Janus\'s offer; a newer offer replaces the old connection', async () => {
  const { c, sent } = await call();
  await c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed1' } });
  const [sub1] = FakePC.all;
  assert.deepEqual(sub1.remote, { type: 'offer', sdp: 'feed1' });
  assert.deepEqual(sent.at(-1), { type: 'call-answer', jsep: { type: 'answer', sdp: 'local-answer' } });
  sub1.onicecandidate({ candidate: null });
  assert.deepEqual(sent.at(-1), { type: 'call-ice', target: 'sub', candidate: null });
  await c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed2' } });
  assert.equal(sub1.closed, true);
});

test('the remote face shows once a track arrives and clears when the peer leaves', async () => {
  const { c, remoteVideo } = await call();
  await c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed1' } });
  FakePC.all[0].ontrack({ track: { kind: 'video' } });
  assert.ok(remoteVideo.srcObject);
  await c.onMessage({ type: 'peer-left' });
  assert.equal(FakePC.all[0].closed, true);
  assert.equal(remoteVideo.srcObject, null);
});

test('one tap unmutes every blocked player (call + shared browser), behind a single button', () => {
  const body = [];
  globalThis.document = { querySelector: () => body[0] ?? null, createElement: () => ({ remove() { body.splice(0); } }),
    body: { append: el => body.push(el) } };
  const done = [];
  askTapToUnmute(() => done.push('call'));
  askTapToUnmute(() => done.push('share'));
  assert.equal(body.length, 1);
  body[0].onclick();
  assert.deepEqual([done, body.length], [['call', 'share'], 0]);
  delete globalThis.document;
});

// ---- front and back camera ----
async function cameras(open) {
  const log = [];
  const track = (kind, facing) => ({ kind, facing, enabled: true, live: true, stop() { this.live = false; log.push(`stop ${facing ?? kind}`); } });
  const list = [track('audio'), track('video', 'user')];
  const stream = { getTracks: () => [...list], addTrack: t => list.push(t), removeTrack: t => list.splice(list.indexOf(t), 1) };
  let asked = 0;
  navigator.mediaDevices.getUserMedia = async c => {
    if (!asked++) return stream;
    const facing = c.video.facingMode.exact ?? c.video.facingMode;
    assert.equal(c.audio, undefined, 'the microphone is not asked for again');
    log.push(`open ${facing}`);
    await open?.(facing);
    const t = track('video', facing);
    return { getTracks: () => [t] };
  };
  FakePC.all = [];
  const added = FakePC.prototype.addTransceiver, senders = FakePC.prototype.getSenders;
  FakePC.prototype.addTransceiver = function (t, init) { added.call(this, t, init); (this.senders ??= []).push({ track: t, async replaceTrack(n) { this.track = n; }, getParameters: () => ({}), async setParameters() {} }); };
  FakePC.prototype.getSenders = function () { return this.senders ?? []; };
  const sent = [];
  const c = await startCall({ send: m => sent.push(m), localVideo: {}, remoteVideo: {} });
  await c.onMessage({ type: 'joined', published: false });
  const undo = () => { FakePC.prototype.addTransceiver = added; FakePC.prototype.getSenders = senders; };
  const out = (pc = FakePC.all[0]) => pc.senders.map(s => s.track.facing ?? s.track.kind);
  return { c, list, log, sent, out, undo, video: () => list.find(t => t.kind === 'video') };
}

test('switching the camera closes one before opening the other, on the same connection, and leaves the sound alone', async t => {
  const { c, list, log, sent, out, undo } = await cameras(); t.after(undo);
  const before = sent.length;
  assert.equal(await c.switchCamera(), true);
  assert.deepEqual(log, ['stop user', 'open environment']);
  assert.deepEqual(out(), ['audio', 'environment']);
  assert.ok(list.find(t => t.kind === 'audio').live);
  assert.equal(sent.length, before);
  assert.equal(FakePC.all.length, 1);
  await c.switchCamera();
  assert.deepEqual(out(), ['audio', 'user']);
  // connected again later: the camera in use then
  await c.switchCamera();
  await c.onMessage({ type: 'joined', published: false });
  assert.deepEqual(out(FakePC.all.at(-1)), ['audio', 'environment']);
});

test('a camera that is off stays off when switched, also if turned off meanwhile', async t => {
  let meanwhile;
  const { c, video, undo } = await cameras(() => meanwhile?.()); t.after(undo);
  video().enabled = false;
  await c.switchCamera();
  assert.deepEqual([video().facing, video().enabled], ['environment', false]);
  video().enabled = true;
  meanwhile = () => { video().enabled = false; };
  await c.switchCamera();
  assert.deepEqual([video().facing, video().enabled], ['user', false]);
});

test('the other camera does not open: back to the one before', async t => {
  const { c, out, video, undo } = await cameras(f => { if (f === 'environment') throw new Error('in use'); }); t.after(undo);
  assert.equal(await c.switchCamera(), false);
  assert.deepEqual(out(), ['audio', 'user']);
  assert.ok(video().live);
});

test('pressed twice: one switch; left meanwhile: the new camera does not stay on', async t => {
  let go;
  const { c, log, video, undo } = await cameras(() => new Promise(r => { go = r; })); t.after(undo);
  const first = c.switchCamera();
  await c.switchCamera();
  assert.deepEqual(log, ['stop user', 'open environment']);
  c.close();
  go();
  await first;
  assert.equal(log.at(-1), 'stop environment');
});
