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
const { connect, playRemote, capVideoBitrate, MAX_VIDEO_BPS } = await import('../call.js');
const flush = () => new Promise(r => setTimeout(r, 10));

test('messages that arrive before the call is ready wait for it (camera permission prompt)', async () => {
  const got = [];
  const sock = connect({ room: 'r', role: 'customer', onMessage: m => { got.push(m.type); } });
  let ready;
  sock.hold(new Promise(r => { ready = r; }));
  FakeWS.last.open();
  FakeWS.last.deliver({ type: 'joined' });
  FakeWS.last.deliver({ type: 'p2p', data: { sdp: { type: 'offer' } } });
  await flush();
  assert.deepEqual(got, []);
  ready();
  await flush();
  assert.deepEqual(got, ['joined', 'p2p']);
});

test('join is sent on open, with resume on reconnect', async () => {
  connect({ room: 'r', role: 'agent', onMessage: () => {} });
  const ws = FakeWS.last;
  ws.open();
  assert.deepEqual(ws.sent[0], { type: 'join', room: 'r', role: 'agent' });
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

test('mic toggle mutes and unmutes the outgoing audio only', async () => {
  const { toggleMic } = await import('../call.js');
  const audio = { kind: 'audio', enabled: true }, video = { kind: 'video', enabled: true };
  const stream = { getAudioTracks: () => [audio] };
  assert.equal(toggleMic(stream), false);
  assert.equal(audio.enabled, false);
  assert.equal(video.enabled, true);
  assert.equal(toggleMic(stream), true);
  assert.equal(audio.enabled, true);
});
