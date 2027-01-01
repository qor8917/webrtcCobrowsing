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

test('a room not open yet (or finished): the page is told, and asks again on the same connection: soon at first, then every 3 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got = [];
  connect({ room: 'r', role: 'customer', onMessage: m => { got.push(m.type); } });
  const ws = FakeWS.last;
  ws.open();
  for (let i = 0; i < 6; i++) {
    ws.deliver({ type: 'no-room' });
    t.mock.timers.tick(499); assert.equal(ws.sent.length, i + 1);
    t.mock.timers.tick(1); assert.deepEqual(ws.sent[i + 1], { type: 'join', room: 'r', role: 'customer' });
  }
  ws.deliver({ type: 'no-room' });
  t.mock.timers.tick(2900); assert.equal(ws.sent.length, 7);
  t.mock.timers.tick(100); assert.equal(ws.sent.length, 8);
  ws.deliver({ type: 'no-room' });
  ws.readyState = 3; // the connection went away meanwhile: reopening joins by itself
  t.mock.timers.tick(3100);
  assert.equal(ws.sent.length, 8);
  for (let i = 0; i < 60; i++) await Promise.resolve();
  assert.deepEqual(got, Array(8).fill('no-room'));
});

// the customer's page may be there a moment before the agent's: in all the same, and a line lost later is only a line lost
test('let in only at the second try: a lost connection is resumed, not begun again', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  connect({ room: 'r', role: 'customer', onMessage: () => {} });
  const first = FakeWS.last;
  first.open();
  first.deliver({ type: 'no-room' });
  t.mock.timers.tick(3000);
  first.deliver({ type: 'joined' });
  first.onclose({ code: 1006 });
  t.mock.timers.tick(1000);
  assert.notEqual(FakeWS.last, first);
  FakeWS.last.open();
  assert.equal(FakeWS.last.sent[0].resume, true);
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
globalThis.MediaStream = class { constructor() { this.tracks = []; } addTrack(t) { this.tracks.push(t); } removeTrack(t) { this.tracks = this.tracks.filter(x => x !== t); } getTracks() { return [...this.tracks]; } };
const tracks = [{ kind: 'audio' }, { kind: 'video' }];
globalThis.navigator = { mediaDevices: { getUserMedia: async () => ({ getTracks: () => tracks }) } };

async function call() {
  FakePC.all = [];
  const sent = [];
  const remoteVideo = { srcObject: null, play: async () => {}, classList: { add() {}, remove() {} } };
  const c = await startCall({ send: m => { if (m.type !== 'my-media') sent.push(m); }, localVideo: {}, remoteVideo });
  await c.ready;
  return { c, sent, remoteVideo };
}

test('a fresh join publishes the camera send-only to Janus', async () => {
  const { c, sent } = await call();
  await c.onMessage({ type: 'joined', published: false });
  assert.deepEqual(FakePC.all[0].transceivers, [{ kind: 'audio', direction: 'sendonly' }, { kind: 'video', direction: 'sendonly' }]);
  assert.deepEqual(sent, [{ type: 'call-publish', n: 1, jsep: { type: 'offer', sdp: 'local-offer' } }]);
  await c.onMessage({ type: 'call-pub-answer', n: 1, jsep: { type: 'answer', sdp: 'janus' } });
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
  await c.ready;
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

// ---- a phone takes the camera from a page in the background, and does not always give it back ----
async function phone(open) {
  const opened = [], ears = {};
  const doc = { hidden: false, addEventListener: (n, f) => { ears[n] = f; } };
  const track = (kind, facing) => ({ kind, facing, enabled: true, muted: false, readyState: 'live', stop() { this.readyState = 'ended'; } });
  const list = [track('audio'), track('video', 'user')];
  const stream = { getTracks: () => [...list], addTrack: t => list.push(t), removeTrack: t => list.splice(list.indexOf(t), 1) };
  navigator.mediaDevices.getUserMedia = async () => stream;
  FakePC.all = [];
  const added = FakePC.prototype.addTransceiver, senders = FakePC.prototype.getSenders;
  FakePC.prototype.addTransceiver = function (t) { (this.senders ??= []).push({ track: t, async replaceTrack(n) { this.track = n; }, getParameters: () => ({}), async setParameters() {} }); };
  FakePC.prototype.getSenders = function () { return this.senders ?? []; };
  const sent = [], states = [];
  const c = await startCall({ send: m => sent.push(m), localVideo: {}, remoteVideo: {}, doc, onState: s => states.push(s) });
  await c.ready;
  await c.onMessage({ type: 'joined', published: false });
  navigator.mediaDevices.getUserMedia = async q => {
    const kind = q.video ? 'video' : 'audio';
    opened.push(q.video ? q.video.facingMode : 'mic');
    await open?.(kind);
    const t = track(kind, q.video?.facingMode);
    return { getTracks: () => [t] };
  };
  return { c, doc, opened, sent, states, of: kind => list.find(t => t.kind === kind), sends: kind => FakePC.all.at(-1).senders.find(s => s.track.kind === kind).track,
    undo() { FakePC.prototype.addTransceiver = added; FakePC.prototype.getSenders = senders; },
    see(on) { doc.hidden = !on; ears.visibilitychange?.(); } };
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('back from another app: a camera and microphone that did not come back are opened again and sent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(); t.after(p.undo);
  p.of('video').enabled = false; // turned off by the person: stays off
  p.see(false);
  p.of('video').readyState = 'ended'; p.of('audio').muted = true;
  t.mock.timers.tick(5000); await settle();
  assert.deepEqual(p.opened, [], 'not from the background');
  p.see(true);
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(p.opened.sort(), ['mic', 'user']);
  for (const kind of ['audio', 'video']) {
    assert.equal(p.sends(kind), p.of(kind));
    assert.deepEqual([p.of(kind).readyState, p.of(kind).muted], ['live', false]);
  }
  assert.equal(p.of('video').enabled, false);
});

test('connected again while the phone had both, then they come back: the page and the other side hear that too', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(); t.after(p.undo);
  p.see(false);
  p.of('video').readyState = p.of('audio').readyState = 'ended';
  p.see(true);
  await p.c.onMessage({ type: 'joined', published: true });
  assert.deepEqual([p.states.at(-1).audio, p.states.at(-1).video], [false, false]);
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual([p.states.at(-1).audio, p.states.at(-1).video], [true, true]);
  assert.deepEqual(p.sent.filter(m => m.type === 'my-media').at(-1), { type: 'my-media', asking: false, audio: true, video: true });
});

test('the camera does not come back: the microphone does, and the page can say what is missing, once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(kind => { if (kind === 'video') throw Object.assign(new Error('in use'), { name: 'NotReadableError' }); }); t.after(p.undo);
  p.see(false);
  p.of('video').readyState = p.of('audio').readyState = 'ended';
  p.see(true); t.mock.timers.tick(1500); await settle();
  assert.deepEqual([p.states.at(-1).audio, p.states.at(-1).video, p.states.at(-1).trouble.name], [true, false, 'NotReadableError']);
  const told = p.states.length;
  t.mock.timers.tick(3000); await settle();
  assert.equal(p.states.length, told, 'not every three seconds');
});

test('the button pressed with nothing missing: the page is told so, not left with an old notice', async t => {
  const p = await phone(); t.after(p.undo);
  const told = p.states.length;
  await p.c.askMedia();
  assert.equal(p.states.length, told + 1);
  assert.deepEqual([p.states.at(-1).audio, p.states.at(-1).video, p.states.at(-1).trouble], [true, true, null]);
});

test('a silent microphone is let go of only once the new one is open, a camera before: Android stays in its call mode', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const was = {}, seen = [];
  const p = await phone(kind => { seen.push([kind, was[kind].readyState]); }); t.after(p.undo);
  Object.assign(was, { audio: p.of('audio'), video: p.of('video') });
  p.see(false); was.video.muted = was.audio.muted = true; p.see(true);
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(seen, [['audio', 'live'], ['video', 'ended']]);
  assert.equal(was.audio.readyState, 'ended');
});

test('the end of a call: the other side falls silent before the microphone goes off', async t => {
  const p = await phone(); t.after(p.undo);
  await p.c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed1' } });
  let then; const sub = p.c.sub, close = sub.close;
  sub.close = function () { then = p.of('audio').readyState; close.call(this); };
  p.c.close();
  assert.equal(then, 'live');
  assert.equal(p.of('audio').readyState, 'ended');
});

test('a camera that is on but gives no picture: opened again on the same connection, the microphone left alone; off stays off', async t => {
  const p = await phone(); t.after(p.undo);
  const old = p.of('video'), mic = p.of('audio');
  old.enabled = false;
  await p.c.mend('camera');
  assert.deepEqual(p.opened, ['user']);
  assert.equal(old.readyState, 'ended');
  assert.notEqual(p.of('video'), old);
  assert.equal(p.sends('video'), p.of('video'));
  assert.equal(p.of('video').enabled, false);
  assert.equal(p.sends('audio'), mic);
  assert.equal(p.sent.filter(m => m.type === 'call-publish').length, 1);
});

test('that did not help: a new connection with the same camera and microphone', async t => {
  const p = await phone(); t.after(p.undo);
  const cam = p.of('video');
  await p.c.mend('connection');
  assert.deepEqual(p.opened, []);
  assert.equal(p.sent.filter(m => m.type === 'call-publish').length, 2);
  assert.equal(p.sends('video'), cam);
});

test('nothing is mended from the background or after the call', async t => {
  const p = await phone(); t.after(p.undo);
  p.doc.hidden = true;
  await p.c.mend('camera'); await p.c.mend('connection');
  p.doc.hidden = false; p.c.close();
  await p.c.mend('camera'); await p.c.mend('connection');
  assert.deepEqual(p.opened, []);
  assert.equal(p.sent.filter(m => m.type === 'call-publish').length, 1);
});

test('back from another app with everything running: nothing is opened', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(); t.after(p.undo);
  p.see(false); p.see(true);
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(p.opened, []);
});

test('a camera lost in front of our eyes (a phone unfolded) is opened again, and again while something else has it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let busy = true;
  const p = await phone(() => { if (busy) throw Object.assign(new Error('in use'), { name: 'NotReadableError' }); }); t.after(p.undo);
  p.of('video').readyState = 'ended'; p.of('video').onended();
  await settle();
  assert.equal(p.opened.length, 1);
  busy = false;
  t.mock.timers.tick(3000); await settle();
  assert.equal(p.sends('video').readyState, 'live');
  t.mock.timers.tick(30_000); await settle();
  assert.equal(p.opened.length, 2);
});

test('the camera is no longer allowed: not asked for over and over', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(() => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); }); t.after(p.undo);
  p.of('video').readyState = 'ended'; p.of('video').onended();
  await settle(); t.mock.timers.tick(30_000); await settle();
  assert.equal(p.opened.length, 1);
});

test('the connection that sends our camera fails: a new one a second later, not after the call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(); t.after(p.undo);
  const publishes = () => p.sent.filter(m => m.type === 'call-publish').length;
  const fail = async () => { const pc = FakePC.all.at(-1); pc.connectionState = 'failed'; pc.onconnectionstatechange(); await settle(); };
  await fail();
  t.mock.timers.tick(1000); await settle();
  assert.equal(publishes(), 2);
  await fail();
  p.c.close();
  t.mock.timers.tick(1000); await settle();
  assert.equal(publishes(), 2);
});

test('the other side does not get through: asked for again, sooner than the browser gives up, and not after the call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = await phone(); t.after(p.undo);
  const asked = () => p.sent.filter(m => m.type === 'call-again').length, state = s => { const pc = FakePC.all.at(-1); pc.connectionState = s; pc.onconnectionstatechange(); };
  const offer = async s => { await p.c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'o' } }); state(s); };
  await offer('connecting');
  t.mock.timers.tick(3900); assert.equal(asked(), 0);
  t.mock.timers.tick(100); assert.equal(asked(), 1);
  state('failed'); t.mock.timers.tick(1000);
  assert.equal(asked(), 1, 'once for each');
  for (const [i, wait] of [5000, 5000, 7000, 10_000].entries()) { await offer('connecting'); t.mock.timers.tick(wait); assert.equal(asked(), i + 2); }
  await offer('connecting'); t.mock.timers.tick(60_000); assert.equal(asked(), 5, 'a slow line gets the time it needs');
  state('failed'); t.mock.timers.tick(1000); assert.equal(asked(), 6);
  await offer('connected'); t.mock.timers.tick(60_000); assert.equal(asked(), 6);
  await offer('connecting'); t.mock.timers.tick(4000); assert.equal(asked(), 7, 'from the start again');
  await offer('connecting'); state('failed'); p.c.close(); t.mock.timers.tick(1000);
  assert.equal(asked(), 7);
});

// back from another app: an offer that waited for the connection goes out right before the one made on joining again
test('two offers under way: the answer to the first is not for the second connection', async () => {
  const { c, sent } = await call();
  await c.onMessage({ type: 'joined', published: false });
  await c.onMessage({ type: 'joined', published: false });
  const [one, two] = sent.filter(m => m.type === 'call-publish'), [old, now] = FakePC.all;
  assert.notEqual(one.n, two.n);
  await c.onMessage({ type: 'call-pub-answer', n: one.n, jsep: { type: 'answer', sdp: 'first' } });
  assert.equal(now.remote, null);
  await c.onMessage({ type: 'call-pub-answer', n: two.n, jsep: { type: 'answer', sdp: 'second' } });
  assert.equal(now.remote.sdp, 'second');
  const before = sent.length;
  old.onicecandidate({ candidate: { candidate: 'x' } });
  assert.equal(sent.length, before, 'a closed connection has nothing more to say');
});

test('back from another app: both pictures play on (a browser may have paused them)', async () => {
  const ears = {}, doc = { hidden: true, addEventListener: (n, f) => { ears[n] = f; } }, played = [];
  navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => tracks });
  const video = name => ({ srcObject: {}, paused: true, play: async () => { played.push(name); } });
  const c = await startCall({ send() {}, localVideo: video('own'), remoteVideo: video('other'), doc });
  ears.visibilitychange();
  assert.deepEqual(played, []);
  doc.hidden = false; ears.visibilitychange();
  assert.deepEqual(played, ['own', 'other']);
  c.close = null;
});

test('own screen: takes the place of the camera on the same connection, and gives it back', async () => {
  const cam = { kind: 'video', stop() { this.stopped = true; } }, mic = { kind: 'audio', stop() {} };
  const shown = { kind: 'video', stop() { this.stopped = true; } };
  const had = navigator.mediaDevices;
  navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [mic, cam] }), getDisplayMedia: async () => ({ getTracks: () => [shown] }) };
  try {
    const { c, sent } = await call();
    await c.onMessage({ type: 'joined', published: false });
    const out = { track: cam, async replaceTrack(t) { this.track = t; }, getParameters: () => ({ encodings: [{}] }), async setParameters(p) { this.bps = p.encodings[0].maxBitrate; } };
    c.pub.getSenders = () => [{ track: mic }, out];
    const states = [];
    assert.equal(await c.startScreen(on => states.push(on)), 'on');
    assert.equal(out.track, shown);
    assert.ok(out.bps > 1_000_000, 'small writing needs more');
    assert.deepEqual(sent.at(-1), { type: 'screen', on: true });
    assert.ok(!cam.stopped);
    await c.onMessage({ type: 'joined', published: true }); // the server may have been restarted
    assert.equal(sent.filter(m => m.type === 'screen').length, 2);
    await shown.onended(); // the browser's own stop button
    assert.equal(out.track, cam);
    assert.equal(out.bps, 1_000_000);
    assert.deepEqual(sent.at(-1), { type: 'screen', on: false });
    assert.deepEqual(states, [true, false]);
    await c.startScreen(() => {});
    c.close();
    assert.ok(shown.stopped);
  } finally { navigator.mediaDevices = had; }
});

// ---- the browser's or the phone's own question: answered late, in part, or with no ----
const refuse = (name = 'NotAllowedError') => { throw Object.assign(new Error('no'), { name }); };
function asked(answer, permissions) {
  const was = globalThis.navigator, log = [], states = [], sent = [];
  globalThis.navigator = { userAgent: '', permissions, mediaDevices: { getUserMedia: async q => {
    const kinds = Object.keys(q).filter(k => q[k]).sort();
    log.push(kinds.join('+'));
    await answer(kinds);
    const list = kinds.map(kind => ({ kind, enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; } }));
    return { getTracks: () => [...list], addTrack: t => list.push(t), removeTrack: t => list.splice(list.indexOf(t), 1) };
  } } };
  FakePC.all = [];
  const start = () => startCall({ send: m => sent.push(m), localVideo: {}, remoteVideo: { play: async () => {}, classList: { add() {}, remove() {} } }, onState: s => states.push(s) });
  return { log, states, sent, start, media: () => sent.filter(m => m.type === 'my-media').at(-1), publishes: () => sent.filter(m => m.type === 'call-publish').length, undo: () => { globalThis.navigator = was; } };
}

test('while the question is open: in the call already, seeing the other side, who is told; then the camera goes out', async t => {
  let yes;
  const k = asked(() => new Promise(r => { yes = r; })); t.after(k.undo);
  const c = await k.start();
  await c.onMessage({ type: 'joined', published: false });
  await c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed1' } });
  assert.equal(k.sent.filter(m => m.type === 'call-answer').length, 1);
  assert.deepEqual(k.media(), { type: 'my-media', asking: true, audio: false, video: false });
  assert.equal(k.publishes(), 0);
  yes(); await c.ready;
  assert.equal(k.publishes(), 1);
  assert.deepEqual(k.media(), { type: 'my-media', asking: false, audio: true, video: true });
});

test('answered only after the call has ended: camera and microphone go off at once', async t => {
  let yes;
  const k = asked(() => new Promise(r => { yes = r; })); t.after(k.undo);
  const c = await k.start();
  await c.onMessage({ type: 'joined', published: false });
  const was = navigator.mediaDevices.getUserMedia; let got;
  c.close(); yes(); await c.ready;
  assert.equal(k.publishes(), 0);
  assert.deepEqual(c.stream.getTracks().filter(t => t.readyState === 'live'), []);
});

test('refused: the call goes on without; asked again by the button, and then allowed, it goes out', async t => {
  let no = true;
  const k = asked(() => { if (no) refuse(); }); t.after(k.undo);
  const c = await k.start();
  await c.onMessage({ type: 'joined', published: false }); await c.ready;
  assert.deepEqual(k.log, ['audio+video'], 'a no is not followed by more questions');
  assert.deepEqual([k.states.at(-1).asking, k.states.at(-1).trouble.name], [false, 'NotAllowedError']);
  assert.deepEqual(k.media(), { type: 'my-media', asking: false, audio: false, video: false });
  assert.equal(k.publishes(), 0);
  assert.equal(await c.switchCamera(), false);
  no = false;
  await c.askMedia();
  assert.equal(k.publishes(), 1);
  assert.deepEqual([k.states.at(-1).video, k.states.at(-1).trouble], [true, null]);
});

test('no camera, or only the microphone allowed: the voice goes out alone, the camera can follow', async t => {
  for (const [name, permissions] of [['NotFoundError'], ['NotAllowedError', { query: async ({ name }) => ({ state: name === 'microphone' ? 'granted' : 'denied' }) }]]) {
    let camera = false;
    const k = asked(kinds => { if (kinds.includes('video') && !camera) refuse(name); }, permissions); t.after(k.undo);
    const c = await k.start();
    await c.onMessage({ type: 'joined', published: false }); await c.ready;
    assert.deepEqual(FakePC.all.at(-1).transceivers.map(x => x.kind), ['audio'], name);
    assert.deepEqual(k.media(), { type: 'my-media', asking: false, audio: true, video: false });
    camera = true;
    await c.askMedia();
    assert.equal(k.log.at(-1), 'video', 'the microphone is not asked for again');
    assert.deepEqual(FakePC.all.at(-1).transceivers.map(x => x.kind), ['audio', 'video']);
    k.undo();
  }
});

test('pressed again while the question is open: one question', async t => {
  let yes;
  const k = asked(() => new Promise(r => { yes = r; })); t.after(k.undo);
  const c = await k.start();
  c.askMedia(); c.askMedia();
  yes(); await c.ready;
  assert.deepEqual(k.log, ['audio+video']);
});

test('own screen: a no is told apart from one that came too late', async t => {
  const k = asked(() => refuse()); t.after(k.undo);
  const c = await k.start(); await c.ready;
  await c.onMessage({ type: 'joined', published: false });
  const track = () => ({ kind: 'video', stop() { this.stopped = true; } });
  navigator.mediaDevices.getDisplayMedia = async () => refuse();
  assert.equal(await c.startScreen(() => {}), 'denied');
  navigator.mediaDevices.getDisplayMedia = async () => { throw Object.assign(new Error('Permission denied by system'), { name: 'NotAllowedError' }); };
  assert.equal(await c.startScreen(() => {}), 'system');
  const late = track();
  navigator.mediaDevices.getDisplayMedia = async () => ({ getTracks: () => [late] });
  assert.equal(await c.startScreen(() => {}, () => false), 'taken');
  assert.equal(late.stopped, true);
  // without a camera there is nothing to take the place of: it goes out by itself, and nothing is left after it
  const shown = track(), seen = [];
  navigator.mediaDevices.getDisplayMedia = async () => ({ getTracks: () => [shown] });
  assert.equal(await c.startScreen(on => seen.push(on)), 'on');
  assert.deepEqual(FakePC.all.at(-1).transceivers.map(x => x.kind), ['video']);
  await c.stopScreen();
  assert.deepEqual([seen, FakePC.all.at(-1).closed], [[true, false], true]);
});

// ---- Android: a sound that starts before the microphone is on goes by the media volume for good, not by the call's
const VOICE = { kind: 'audio', id: 'their voice' }, FACE = { kind: 'video', id: 'their face' };
async function hearing(t, answer, userAgent = 'Linux; Android 17') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const k = asked(answer); t.after(k.undo);
  navigator.userAgent = userAgent;
  const added = [], was = globalThis.MediaStream;
  globalThis.MediaStream = class { addTrack(x) { added.push(x.kind); } getTracks() { return []; } removeTrack() {} }; t.after(() => { globalThis.MediaStream = was; });
  const c = await k.start();
  await c.onMessage({ type: 'joined', published: false });
  await c.onMessage({ type: 'call-offer', jsep: { type: 'offer', sdp: 'feed1' } });
  const sub = c.sub;
  added.length = 0;
  sub.ontrack({ track: FACE }); sub.ontrack({ track: VOICE });
  return { c, k, added, sub };
}
test('Android: their voice starts once the microphone is on, their face at once', async t => {
  let yes;
  const { c, added } = await hearing(t, () => new Promise(r => { yes = r; }));
  assert.deepEqual(added, ['video']);
  yes(); await c.ready;
  assert.ok(added.includes('audio'));
});
// a microphone that says nothing, for who gave none
function silent(t, log = []) {
  const was = globalThis.AudioContext;
  globalThis.AudioContext = class { constructor(o) { this.o = o; } get sinkId() { return ''; } suspend() { log.push('suspend'); } close() { log.push('close'); }
    createMediaStreamDestination() { log.push(this.o?.sinkId?.type); return { stream: { getTracks: () => [{ kind: 'audio', id: 'silence', stop() {} }] } }; } };
  t.after(() => { globalThis.AudioContext = was; });
  return log;
}
test('Android: refused: a silent microphone goes out first, then their voice is heard', async t => {
  const log = silent(t);
  let no;
  const { c, added } = await hearing(t, () => new Promise((_, r) => { no = () => r(Object.assign(new Error('no'), { name: 'NotAllowedError' })); }));
  assert.deepEqual([log, added], [[], ['video']]);
  no(); await c.ready;
  assert.deepEqual(log, ['none'], 'it plays on no output of its own');
  assert.deepEqual(added, ['video', 'audio']);
  assert.deepEqual(c.pub.transceivers.map(x => x.kind ?? x.track?.kind), ['audio']);
  assert.equal(c.stream.getTracks().length, 0, 'the buttons still know that there is no microphone');
  c.close(); assert.equal(log.at(-1), 'close');
});
test('Android: the question is left open: the silent microphone after ten seconds, and their voice', async t => {
  const log = silent(t), { c, added } = await hearing(t, () => new Promise(() => {}));
  t.mock.timers.tick(9900); assert.deepEqual([log, added], [[], ['video']]);
  t.mock.timers.tick(200); await new Promise(r => setImmediate(r));
  assert.deepEqual([log, added], [['none'], ['video', 'audio']]);
  assert.deepEqual(c.pub.transceivers.map(x => x.kind ?? x.track?.kind), ['audio']);
});
test('Android: the answer comes after the silent microphone went out: the real one takes its place', async t => {
  let yes;
  const log = silent(t), { c } = await hearing(t, () => new Promise(r => { yes = r; }));
  t.mock.timers.tick(10_100); await new Promise(r => setImmediate(r));
  yes(); await c.ready;
  assert.equal(log.at(-1), 'close');
  assert.ok(c.pub.transceivers.length === 2 && c.stream.getTracks().length === 2);
});
test('Android: a connection given up meanwhile does not speak later', async t => {
  let yes;
  const { c, added } = await hearing(t, () => new Promise(r => { yes = r; }));
  await c.onMessage({ type: 'peer-left' });
  yes(); await c.ready;
  assert.deepEqual(added, ['video']);
});
test('elsewhere: their voice at once', async t => {
  const { added } = await hearing(t, () => new Promise(() => {}), 'Windows NT 10.0');
  assert.deepEqual(added, ['video', 'audio']);
});

test('their voice started again: silent for long enough that Android gives it a new output, then back', async t => {
  const { c, added } = await hearing(t, () => {});
  await c.ready;
  assert.equal(c.voice, true);
  added.length = 0;
  const done = c.restartVoice();
  t.mock.timers.tick(5400); assert.deepEqual(added, []);
  t.mock.timers.tick(200); await done;
  assert.deepEqual(added, ['audio']);
  const again = c.restartVoice(); await c.onMessage({ type: 'peer-left' });
  assert.equal(c.voice, false);
  t.mock.timers.tick(6000); await again;
  assert.deepEqual(added, ['audio']);
});
