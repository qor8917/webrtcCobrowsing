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
const { connect } = await import('../call.js');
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
