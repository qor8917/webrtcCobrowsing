import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { Janus, mountpointBody } from '../janus.js';

// Fake Janus: replies per request using `fake.reply(msg, send)`; records everything received.
const fake = { received: [], reply: null };
let wss, url, j;

function defaultReply(m, send) {
  if (m.janus === 'create') return send({ janus: 'success', transaction: m.transaction, data: { id: 111 } });
  if (m.janus === 'attach') return send({ janus: 'success', transaction: m.transaction, session_id: 111, data: { id: 222 } });
  if (m.janus === 'keepalive' || m.janus === 'trickle') return send({ janus: 'ack', transaction: m.transaction, session_id: 111 });
  if (m.janus === 'detach') return send({ janus: 'success', transaction: m.transaction, session_id: 111 });
}

before(async () => {
  wss = new WebSocketServer({ port: 0, handleProtocols: p => (p.has('janus-protocol') ? 'janus-protocol' : false) });
  wss.on('connection', ws => ws.on('message', raw => {
    const m = JSON.parse(raw);
    fake.received.push(m);
    const send = o => ws.send(JSON.stringify(o));
    (fake.reply && fake.reply(m, send)) || defaultReply(m, send);
  }));
  await new Promise(r => wss.on('listening', r));
  url = `ws://127.0.0.1:${wss.address().port}`;
  j = new Janus(url, { keepaliveMs: 20 });
  await j.connect();
});
after(() => { j.close(); wss.close(); });

// keepalives arrive every 20ms, so look up the last message of a given kind
const lastOf = kind => fake.received.findLast(m => m.janus === kind);

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('waitFor timeout');
}

test('connect creates session and sends keepalive', async () => {
  assert.equal(j.sessionId, 111);
  await waitFor(() => fake.received.some(m => m.janus === 'keepalive' && m.session_id === 111));
});

test('attach returns handle id', async () => {
  assert.equal(await j.attach(), 222);
  assert.equal(lastOf('attach').plugin, 'janus.plugin.streaming');
});

test('message resolves on event after ack, with jsep', async () => {
  fake.reply = (m, send) => {
    if (m.janus !== 'message') return false;
    send({ janus: 'ack', transaction: m.transaction });
    send({ janus: 'event', transaction: m.transaction, sender: m.handle_id,
      plugindata: { plugin: 'janus.plugin.streaming', data: { streaming: 'event' } },
      jsep: { type: 'offer', sdp: 'v=0' } });
    return true;
  };
  const r = await j.message(222, { request: 'watch', id: 5000 });
  assert.deepEqual(r.jsep, { type: 'offer', sdp: 'v=0' });
  assert.deepEqual(r.data, { streaming: 'event' });
  const sent = lastOf('message');
  assert.equal(sent.handle_id, 222);
  assert.deepEqual(sent.body, { request: 'watch', id: 5000 });
  fake.reply = null;
});

test('message sends jsep when given', async () => {
  fake.reply = (m, send) => {
    if (m.janus !== 'message') return false;
    send({ janus: 'ack', transaction: m.transaction });
    send({ janus: 'event', transaction: m.transaction, plugindata: { data: { streaming: 'event', result: { status: 'starting' } } } });
    return true;
  };
  await j.message(222, { request: 'start' }, { type: 'answer', sdp: 'a' });
  assert.deepEqual(lastOf('message').jsep, { type: 'answer', sdp: 'a' });
  fake.reply = null;
});

test('message resolves on success for sync requests', async () => {
  fake.reply = (m, send) => {
    if (m.janus !== 'message') return false;
    send({ janus: 'success', transaction: m.transaction, plugindata: { data: { streaming: 'created', created: 'x' } } });
    return true;
  };
  const r = await j.message(222, mountpointBody(5000, 5000));
  assert.equal(r.data.streaming, 'created');
  fake.reply = null;
});

test('message rejects on plugin error', async () => {
  fake.reply = (m, send) => {
    if (m.janus !== 'message') return false;
    send({ janus: 'success', transaction: m.transaction, plugindata: { data: { error_code: 456, error: 'No such mountpoint' } } });
    return true;
  };
  await assert.rejects(j.message(222, { request: 'destroy', id: 1 }), /No such mountpoint/);
  fake.reply = null;
});

test('message rejects on janus error', async () => {
  fake.reply = (m, send) => {
    if (m.janus !== 'message') return false;
    send({ janus: 'error', transaction: m.transaction, error: { code: 458, reason: 'No such session' } });
    return true;
  };
  await assert.rejects(j.message(222, { request: 'watch', id: 1 }), /No such session/);
  fake.reply = null;
});

test('trickle sends candidate, null means completed', async () => {
  await j.trickle(222, { candidate: 'c', sdpMid: 'v' });
  assert.deepEqual(lastOf('trickle').candidate, { candidate: 'c', sdpMid: 'v' });
  await j.trickle(222, null);
  assert.deepEqual(lastOf('trickle').candidate, { completed: true });
});

test('detach', async () => {
  await j.detach(222);
  assert.ok(lastOf('detach'));
});

test('mountpointBody pins h264 settings, and keeps sound and picture in separate streams', () => {
  assert.deepEqual(mountpointBody(5000, 5000), {
    request: 'create', type: 'rtp', id: 5000, description: 'cobrowse-5000', permanent: false,
    media: [{ type: 'video', mid: 'v', port: 5000, pt: 96, codec: 'h264',
              fmtp: 'profile-level-id=42e028;packetization-mode=1', msid: 'screen v' },
            { type: 'audio', mid: 'a', port: 5002, pt: 111, codec: 'opus', fmtp: 'stereo=1;sprop-stereo=1', msid: 'sound a' }],
  });
});

test('apiSecret is sent on every request so other containers on the network cannot drive Janus', async t => {
  const start = fake.received.length;
  const s = new Janus(url, { keepaliveMs: 20, apiSecret: 'sekret' });
  t.after(() => s.close());
  await s.connect();
  await s.attach();
  await waitFor(() => fake.received.slice(start).some(m => m.janus === 'keepalive' && m.apisecret === 'sekret'));
  for (const m of fake.received.slice(start).filter(m => ['create', 'attach'].includes(m.janus))) assert.equal(m.apisecret, 'sekret');
});

test('events Janus sends on its own (no transaction, e.g. webrtcup) reach that handle\'s listener until detach', async () => {
  fake.reply = null;
  const got = [];
  j.on(333, m => got.push(m.janus));
  const ws = [...wss.clients][0];
  ws.send(JSON.stringify({ janus: 'webrtcup', session_id: 111, sender: 333 }));
  ws.send(JSON.stringify({ janus: 'webrtcup', session_id: 111, sender: 444 })); // another handle: not ours
  await waitFor(() => got.length === 1);
  await j.detach(333);
  ws.send(JSON.stringify({ janus: 'hangup', session_id: 111, sender: 333 }));
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(got, ['webrtcup']);
});
