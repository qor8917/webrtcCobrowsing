import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createInputChannel } from '../input-channel.js';

class FakePc {
  static all = [];
  constructor() { FakePc.all.push(this); this.connectionState = 'new'; }
  createDataChannel(label, opts) { return (this.ch = { label, opts, readyState: 'connecting', sent: [], send(s) { this.sent.push(JSON.parse(s)); } }); }
  async createOffer() { return { type: 'offer', sdp: 'o' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() { this.closed = true; }
  state(s) { this.connectionState = s; this.onconnectionstatechange(); }
}
const make = () => { FakePc.all = []; const sent = []; return { sent, ch: createInputChannel({ send: m => sent.push(m), Pc: FakePc }), pc: () => FakePc.all.at(-1) }; };

test('opens on join, in order and without loss, and takes the answer', async () => {
  const { sent, ch, pc } = make();
  await ch.onMessage({ type: 'joined' });
  assert.deepEqual(sent, [{ type: 'input-publish', n: 1, jsep: { type: 'offer', sdp: 'o' } }]);
  assert.equal(pc().ch.opts, undefined); // the default: ordered and reliable
  await ch.onMessage({ type: 'input-answer', n: 1, jsep: { type: 'answer', sdp: 'x' } });
  assert.deepEqual(pc().remote, { type: 'answer', sdp: 'x' });
  pc().onicecandidate({ candidate: null });
  assert.deepEqual(sent.at(-1), { type: 'call-ice', target: 'input', candidate: null });
});

test('numbers what it sends, and sends nothing before the channel is open', async () => {
  const { ch, pc } = make();
  ch.send({ type: 'key', key: 'a' });
  await ch.onMessage({ type: 'joined' });
  ch.send({ type: 'key', key: 'b' });
  pc().ch.readyState = 'open';
  ch.send({ type: 'key', key: 'c' }); ch.send({ type: 'key', key: 'd' });
  assert.deepEqual(pc().ch.sent, [{ n: 0, type: 'key', key: 'c' }, { n: 1, type: 'key', key: 'd' }]);
});

test('is opened again after the websocket came back or the connection failed (the phone changed networks)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { ch, pc } = make();
  await ch.onMessage({ type: 'joined' });
  const first = pc();
  await ch.onMessage({ type: 'joined', published: true });
  assert.ok(first.closed); assert.equal(FakePc.all.length, 2);
  first.state('failed'); mock.timers.tick(5000);
  assert.equal(FakePc.all.length, 2, 'an old connection does not matter');
  pc().state('failed'); mock.timers.tick(1000);
  assert.equal(FakePc.all.length, 3);
  ch.close(); pc().state('failed'); mock.timers.tick(5000);
  assert.equal(FakePc.all.length, 3, 'closed for good');
  assert.ok(pc().closed);
  mock.timers.reset();
});

test('two offers under way: the answer to the first is not for the second connection', async () => {
  const { sent, ch, pc } = make();
  await ch.onMessage({ type: 'joined' });
  await ch.onMessage({ type: 'joined' });
  const [one, two] = sent.filter(m => m.type === 'input-publish');
  await ch.onMessage({ type: 'input-answer', n: one.n, jsep: { type: 'answer', sdp: 'first' } });
  assert.equal(pc().remote, undefined);
  await ch.onMessage({ type: 'input-answer', n: two.n, jsep: { type: 'answer', sdp: 'second' } });
  assert.equal(pc().remote.sdp, 'second');
});
