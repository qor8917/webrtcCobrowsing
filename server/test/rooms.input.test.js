import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';

// What people do on the shared screen comes over a data channel: browser -> Janus -> UDP port -> rooms.
const conn = () => ({ isAgent: true, sent: [], send(s) { this.sent.push(JSON.parse(s)); }, close() {} });
const OFFER = { type: 'offer', sdp: 'o' };
const KEY = { type: 'key', key: 'a' };
let rooms, calls, ports, a, c, box, failForward;
const janus = () => {
  let h = 100;
  return {
    on() {},
    async attach() { return ++h; },
    async message(handle, body, jsep) {
      calls.push({ handle, ...body, ...(jsep && { jsep }) });
      if (failForward && body.request === 'rtp_forward') throw new Error('no forward');
      return { data: {}, jsep: { type: 'answer', sdp: `answer-${body.request}` } };
    },
    async trickle(handle, candidate) { calls.push({ handle, candidate }); },
    async detach(handle) { calls.push({ detach: handle }); },
  };
};
const requests = r => calls.filter(x => x.request === r);
const publish = async conn => { await rooms.onClientMessage(conn, { type: 'input-publish', jsep: OFFER }); return ports.at(-1); };
let n;
const say = (port, msg) => port.onMessage(JSON.stringify({ n: n++, ...msg }));

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  calls = []; ports = []; n = 0; failForward = false; box = { id: 'b1', conn: conn() };
  rooms = createRooms({ janus: janus(), ctrlHandle: 1, docker: { async removeContainer() {} }, pool: { take: async () => box },
    openInput: async onMessage => { const p = { host: '10.0.0.9', port: 40000 + ports.length, onMessage, closed: false, close() { this.closed = true; } }; ports.push(p); return p; } });
  a = conn(); c = conn();
  await rooms.onClientMessage(a, { type: 'join', room: 'r1', role: 'agent' });
  await rooms.onClientMessage(c, { type: 'join', room: 'r1', role: 'customer' });
});
afterEach(() => mock.timers.reset());
const share = async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  await rooms.onAgentMessage(box.conn, { type: 'ready' });
  box.conn.sent.length = 0;
};

test('input-publish: a data-only publisher, forwarded to a port of its own, and the answer back', async () => {
  await publish(c);
  const [pub] = requests('publish');
  assert.deepEqual([pub.audio, pub.video, pub.data, pub.jsep], [false, false, true, OFFER]);
  const [join] = requests('join'), [fwd] = requests('rtp_forward');
  assert.equal(join.handle, pub.handle);
  assert.deepEqual([fwd.room, fwd.publisher_id, fwd.host, fwd.data_port], [join.room, join.id, '10.0.0.9', 40000]);
  assert.deepEqual(c.sent.at(-1), { type: 'input-answer', jsep: { type: 'answer', sdp: 'answer-publish' } });
  await publish(a);
  assert.notEqual(ports[0].port, ports[1].port);
  assert.equal(requests('create').length, 1);
  assert.ok(requests('create')[0].publishers >= 4, 'two cameras and two input channels');
});

test('nobody is subscribed to an input channel: the other side must not receive what is typed', async () => {
  await publish(a); await publish(c);
  assert.equal(calls.filter(x => x.ptype === 'subscriber').length, 0);
});

test('its ICE candidates reach its own handle', async () => {
  await publish(c);
  await rooms.onClientMessage(c, { type: 'call-ice', target: 'input', candidate: { candidate: 'x' } });
  assert.equal(calls.at(-1).handle, requests('publish')[0].handle);
});

test('input reaches the shared browser marked with who it came from', async () => {
  const pa = await publish(a), pc = await publish(c);
  await share();
  say(pa, KEY); say(pc, KEY);
  assert.deepEqual(box.conn.sent, [{ ...KEY, from: 'agent' }, { ...KEY, from: 'customer' }]);
});

test('only valid input is passed on: nothing else can be asked for over the data channel', async () => {
  const p = await publish(c);
  await share();
  p.onMessage('not json');
  say(p, { type: 'touch', phase: 'start', points: [{ x: 9, y: 0, id: 0 }] });
  say(p, { type: 'leave' });
  say(p, { type: 'file-reply', id: 'f', files: [] });
  assert.deepEqual(box.conn.sent, []);
  say(p, KEY);
  assert.equal(box.conn.sent.length, 1);
});

test('input sent over the websocket is no longer taken; files still are', async () => {
  await share();
  await rooms.onClientMessage(c, KEY);
  assert.deepEqual(box.conn.sent, []);
  await rooms.onClientMessage(c, { type: 'file-reply', id: 'f', files: [] });
  assert.deepEqual(box.conn.sent, [{ type: 'file-reply', id: 'f', files: [], from: 'customer' }]);
});

test('input goes on while the websocket is away for a moment', async () => {
  const p = await publish(c);
  await share();
  await rooms.onClientClose(c);
  say(p, KEY);
  assert.equal(box.conn.sent.length, 1);
});

test('a new channel takes the place of the old one', async () => {
  const p1 = await publish(c), h1 = requests('publish')[0].handle, p2 = await publish(c);
  await share();
  assert.ok(p1.closed);
  assert.ok(calls.some(x => x.detach === h1));
  say(p1, KEY);
  assert.deepEqual(box.conn.sent, []);
  say(p2, KEY);
  assert.equal(box.conn.sent.length, 1);
});

test('leaving closes the channel', async () => {
  const p = await publish(c);
  await rooms.onClientMessage(c, { type: 'leave' });
  assert.ok(p.closed);
  assert.ok(calls.some(x => x.detach === requests('publish')[0].handle));
});

test('a channel that could not be set up leaves nothing open', async () => {
  failForward = true;
  const p = await publish(c);
  assert.ok(p.closed);
  assert.equal(c.sent.some(m => m.type === 'input-answer'), false);
});

test("marks go to the other side's page, never to the shared browser, and only during a share", async () => {
  const mark = { type: 'mark', id: 0, phase: 'start', points: [[.5, .5]] };
  const pa = await publish(a), pc = await publish(c);
  const marks = conn => conn.sent.filter(m => m.type === 'mark');
  say(pa, mark);
  assert.equal(marks(c).length, 0);
  await share();
  say(pa, mark);
  assert.deepEqual(marks(c), [mark]);
  n = 0;
  say(pc, mark);
  assert.deepEqual(marks(a), [mark]);
  assert.deepEqual(marks(c), [mark], 'not back to who drew it');
  assert.equal(marks(box.conn).length, 0);
  // drawing is not using the page: a file picker still goes to whoever clicked last
  n = 0; say(pc, { type: 'touch', phase: 'start', points: [{ x: .1, y: .1, id: 0 }] });
  say(pa, mark);
  await rooms.onAgentMessage(box.conn, { type: 'filechooser', id: 'f' });
  assert.equal(c.sent.at(-1).type, 'filechooser');
});

test('marks also go over while one of them shows their own screen, both ways, and no longer once it ended', async () => {
  const mark = { type: 'mark', id: 0, phase: 'start', points: [[.5, .5]] };
  const pa = await publish(a), pc = await publish(c);
  const marks = conn => conn.sent.filter(m => m.type === 'mark').length;
  await rooms.onClientMessage(c, { type: 'screen', on: true });
  say(pa, mark); say(pc, mark);
  assert.deepEqual([marks(a), marks(c)], [1, 1]);
  await rooms.onClientMessage(c, { type: 'screen', on: false });
  say(pa, mark);
  assert.equal(marks(c), 1);
});

test('what is in a private field never leaves the server, not even to whoever is in as the customer', async () => {
  await share();
  const secret = { inputType: 'text', value: '1234', private: true };
  await rooms.onAgentMessage(box.conn, { type: 'focus', editable: true, ...secret, selStart: 4, selEnd: 4 });
  assert.deepEqual(a.sent.at(-1), { type: 'focus', editable: true, inputType: 'text', private: true });
  assert.deepEqual(c.sent.at(-1), a.sent.at(-1));
  await rooms.onAgentMessage(box.conn, { type: 'editables', items: [secret, { inputType: 'text', value: 'open', private: false }] });
  assert.deepEqual(a.sent.at(-1).items, [{ inputType: 'text', private: true }, { inputType: 'text', value: 'open', private: false }]);
  assert.deepEqual(c.sent.at(-1), a.sent.at(-1));
});

// off without a goodbye (phone switched off), and not back in time
async function gone(conn) {
  await rooms.onClientClose(conn);
  mock.timers.tick(30_000);
  await new Promise(r => setImmediate(r));
}

test('the shared browser is told when the agent has no customer to ask', async () => {
  const pa = await publish(a);
  await share();
  say(pa, KEY);
  assert.deepEqual(box.conn.sent.at(-1), { ...KEY, from: 'agent' });
  await gone(c);
  await share();
  say(pa, KEY);
  assert.deepEqual(box.conn.sent.at(-1), { ...KEY, from: 'agent', alone: true });
});

test('an agent alone may use a private field (a password), but still not read it', async () => {
  await gone(c);
  await share();
  await rooms.onAgentMessage(box.conn, { type: 'focus', editable: true, inputType: 'password', value: 'x', private: true });
  assert.deepEqual(a.sent.at(-1), { type: 'focus', editable: true, inputType: 'password', private: false });
  await rooms.onAgentMessage(box.conn, { type: 'editables', items: [{ inputType: 'text', value: '1234', private: true }] });
  assert.deepEqual(a.sent.at(-1).items, [{ inputType: 'text', private: false }]);
});
