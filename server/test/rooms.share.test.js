import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';
import { mountpointBody } from '../janus.js';

const CTRL = 1;
const flush = () => new Promise(r => setImmediate(r));
function fakeConn() {
  return { isAgent: true, sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
}
function fakeJanus() {
  let h = 100;
  return {
    calls: [],
    async attach() { this.calls.push(['attach']); return ++h; },
    async message(handle, body, jsep) {
      this.calls.push(jsep ? ['message', handle, body, jsep] : ['message', handle, body]);
      return body.request === 'watch' ? { jsep: { type: 'offer', sdp: 'o' } } : { data: {} };
    },
    async trickle(handle, c) { this.calls.push(['trickle', handle, c]); },
    async detach(handle) { this.calls.push(['detach', handle]); },
    listeners: new Map(),
    on(handle, fn) { this.listeners.set(handle, fn); },
  };
}
function fakeDocker() {
  return {
    created: [], removed: [],
    async removeContainer(id) { this.removed.push(id); },
  };
}
// the pool hands out live containers c1, c2, ... each with its own agent socket
function fakePool() {
  return {
    boxes: [], hold: false, pending: [],
    take() {
      const box = { id: 'c' + (this.boxes.length + 1), conn: fakeConn() };
      this.boxes.push(box);
      if (!this.hold) return Promise.resolve(box);
      return new Promise(r => this.pending.push(() => r(box)));
    },
    msgs: [], closes: [],
    onMessage(conn, m) { this.msgs.push(m); },
    onClose(conn) { this.closes.push(conn); },
  };
}

let rooms, janus, docker, pool, a, c, inputs;
const DEVICE = { type: 'device', w: 390, h: 668, dpr: 3, ua: 'UA' };

async function joinRoom(id, withDevice = true) {
  const ag = fakeConn(), cu = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: id, role: 'agent' });
  await rooms.onClientMessage(cu, { type: 'join', room: id, role: 'customer' });
  if (withDevice) await rooms.onClientMessage(cu, DEVICE);
  return [ag, cu];
}
// what they do on the shared screen comes over their data channel
async function input(conn, msg) {
  await rooms.onClientMessage(conn, { type: 'input-publish', jsep: { type: 'offer', sdp: 'o' } });
  inputs.at(-1)(JSON.stringify({ n: 0, ...msg }));
}
async function startReady(ag = a) {
  await rooms.onClientMessage(ag, { type: 'share-start' });
  const agent = pool.boxes.at(-1).conn;
  await rooms.onAgentMessage(agent, { type: 'ready' });
  return agent;
}

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  janus = fakeJanus(); docker = fakeDocker(); pool = fakePool();
  inputs = [];
  rooms = createRooms({ janus, ctrlHandle: CTRL, docker, pool, openInput: async onMessage => { inputs.push(onMessage); return { host: 'h', port: 1, close() {} }; } });
  [a, c] = await joinRoom('r1');
});
afterEach(() => mock.timers.reset());

test('share-start creates mountpoint and claims a pooled container with the customer size and UA', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.deepEqual(janus.calls[0], ['message', CTRL, mountpointBody(5000, 5000)]);
  assert.deepEqual(pool.boxes[0].conn.sent, [{ type: 'claim', w: 390, h: 668, ua: 'UA', rtpPort: 5000, audioPort: 5002 }]);
});

test('a stream left in Janus by an earlier server process is replaced, and the share starts', async () => {
  const message = janus.message.bind(janus);
  let left = true; // the server was restarted during a share: Janus kept running, and kept its stream
  janus.message = async (h, body, jsep) => {
    const r = await message(h, body, jsep);
    if (body.request === 'destroy' && body.id === 5000) left = false;
    if (body.request === 'create' && body.id === 5000 && left) throw new Error('janus plugin error 456: A stream with the provided ID already exists');
    return r;
  };
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.equal(pool.boxes[0]?.conn.sent[0]?.type, 'claim');
  assert.ok(!a.sent.some(m => m.type === 'share-error'));
});

test('any other Janus failure is still a failed share', async () => {
  janus.message = async (h, body) => { if (body.request === 'create') throw new Error('janus plugin error 455: no'); return { data: {} }; };
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.equal(a.sent.at(-1).reason, 'failed');
});

test('the claim carries the customer browser identity', async () => {
  await rooms.onClientMessage(c, { ...DEVICE, platform: 'iPhone', langs: ['ko-KR'], tz: 'Asia/Seoul' });
  await rooms.onClientMessage(a, { type: 'share-start' });
  const claim = pool.boxes[0].conn.sent[0];
  assert.deepEqual([claim.platform, claim.langs, claim.tz], ['iPhone', ['ko-KR'], 'Asia/Seoul']);
});

test('a location request goes to the customer only; their reply goes to the container', async () => {
  const agent = await startReady();
  await rooms.onAgentMessage(agent, { type: 'geo-request', id: 'g1', origin: 'https://map.example' });
  assert.equal(c.sent.at(-1).type, 'geo-request');
  assert.notEqual(a.sent.at(-1).type, 'geo-request');
  await rooms.onClientMessage(c, { type: 'geo-reply', id: 'g1', ok: true, lat: 37.5, lng: 127, acc: 20 });
  assert.deepEqual(agent.sent.at(-1), { type: 'geo-reply', id: 'g1', ok: true, lat: 37.5, lng: 127, acc: 20 });
});

test('the agent can share alone: a phone-sized screen, and nobody\'s identity', async () => {
  const ag = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  const agent = await startReady(ag);
  assert.deepEqual(agent.sent, [{ type: 'claim', w: 412, h: 780, rtpPort: 5000, audioPort: 5002 }]);
  assert.equal(ag.sent.at(-1).type, 'share-offer');
});

test('a customer who comes into a running share sees it, and it becomes their size and browser', async () => {
  const ag = fakeConn(), cu = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  const agent = await startReady(ag);
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  assert.equal(cu.sent.at(-1).type, 'share-offer');
  await rooms.onClientMessage(cu, { ...DEVICE, platform: 'iPhone', langs: ['ko-KR'], tz: 'Asia/Seoul' });
  assert.deepEqual(agent.sent.at(-1), { type: 'resize', w: 390, h: 668, ua: 'UA', platform: 'iPhone', langs: ['ko-KR'], tz: 'Asia/Seoul' });
});

test('a customer who comes in while the browser is still starting gets their size once it is ready', async () => {
  const ag = fakeConn(), cu = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  await rooms.onClientMessage(ag, { type: 'share-start' });
  const agent = pool.boxes.at(-1).conn;
  await rooms.onClientMessage(cu, { type: 'join', room: 'r2', role: 'customer' });
  await rooms.onClientMessage(cu, DEVICE);
  assert.equal(agent.sent.length, 1);
  await rooms.onAgentMessage(agent, { type: 'ready' });
  assert.deepEqual(agent.sent.at(-1), { type: 'resize', w: 390, h: 668, ua: 'UA' });
});

test('a location request with no customer there is denied at once', async () => {
  const ag = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: 'r2', role: 'agent' });
  const agent = await startReady(ag);
  await rooms.onAgentMessage(agent, { type: 'geo-request', id: 'g1', origin: 'https://map.example' });
  assert.deepEqual(agent.sent.at(-1), { type: 'geo-reply', id: 'g1', ok: false });
});

test('a container socket no share owns is the pool\'s: messages and close go there', async () => {
  const idle = fakeConn();
  await rooms.onAgentMessage(idle, { type: 'pool-ready', token: 't' });
  await rooms.onAgentClose(idle);
  assert.deepEqual(pool.msgs, [{ type: 'pool-ready', token: 't' }]);
  assert.deepEqual(pool.closes, [idle]);
});

test('share stopped while waiting for a container -> that container is removed, never claimed', async () => {
  pool.hold = true;
  const starting = rooms.onClientMessage(a, { type: 'share-start' }); await flush();
  await rooms.onClientMessage(a, { type: 'share-stop' });
  pool.pending[0](); await starting;
  assert.deepEqual(docker.removed, ['c1']);
  assert.deepEqual(pool.boxes[0].conn.sent, []);
});

test('health-ok from a claimed container is not broadcast to clients', async () => {
  const agent = await startReady();
  const before = a.sent.length;
  await rooms.onAgentMessage(agent, { type: 'health-ok' });
  assert.equal(a.sent.length, before);
});

// marks are drawn in the shared page's own pixels (web/marks.js): both pages have to know how wide it is
test('both are told the width of the shared page, with the video and again when the phone is turned', async () => {
  await startReady();
  const sizes = x => x.sent.filter(m => m.type === 'share-size').map(m => m.w);
  const w = sizes(c)[0];
  assert.ok(w > 0);
  assert.deepEqual(sizes(a), [w]);
  await rooms.onClientMessage(c, { type: 'device', w: w + 300, h: 390, dpr: 2, ua: 'x' });
  assert.deepEqual([sizes(a), sizes(c)], [[w, w + 300], [w, w + 300]]);
});

test('ready -> watch for both clients and share-offer to each', async () => {
  await startReady();
  assert.deepEqual(a.sent.at(-1), { type: 'share-offer', jsep: { type: 'offer', sdp: 'o' } });
  assert.deepEqual(c.sent.at(-1), { type: 'share-offer', jsep: { type: 'offer', sdp: 'o' } });
  assert.equal(janus.calls.filter(x => x[2]?.request === 'watch' && x[2].id === 5000).length, 2);
});

test('share-answer starts the handle, share-ice trickles', async () => {
  await startReady();
  const jsep = { type: 'answer', sdp: 'a' };
  await rooms.onClientMessage(c, { type: 'share-answer', jsep });
  const watchOf = conn => janus.calls.find(x => x[2]?.request === 'start' && x[3] === jsep);
  assert.ok(watchOf(c));
  await rooms.onClientMessage(c, { type: 'share-ice', candidate: null });
  assert.equal(janus.calls.at(-1)[0], 'trickle');
  assert.equal(janus.calls.at(-1)[2], null);
});

test('share-again: whoever did not get the screen is offered it anew, the other one keeps theirs; not without a share', async () => {
  const offers = conn => conn.sent.filter(m => m.type === 'share-offer').length;
  await rooms.onClientMessage(c, { type: 'share-again' });
  assert.equal(offers(c), 0);
  await startReady();
  await rooms.onClientMessage(c, { type: 'share-again' });
  assert.deepEqual([offers(c), offers(a)], [2, 1]);
  assert.equal(janus.calls.filter(x => x[0] === 'detach').length, 1);
});

test('no ready within 15s -> cleanup and share-error timeout', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  mock.timers.tick(15_000); await flush(); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.ok(janus.calls.some(([, , b]) => b?.request === 'destroy' && b.id === 5000));
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'timeout' });
  assert.deepEqual(c.sent.at(-1), { type: 'share-error', reason: 'timeout' });
});

test('mountpoint creation failure -> share-error failed and the port is free again', async () => {
  const message = janus.message;
  janus.message = async () => { throw new Error('janus down'); };
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'failed' });
  janus.message = message;
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.equal(pool.boxes.at(-1).conn.sent[0].rtpPort, 5000);
});

test('4th concurrent share -> busy', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  for (const id of ['r2', 'r3']) { const [ag] = await joinRoom(id); await rooms.onClientMessage(ag, { type: 'share-start' }); }
  const [ag4] = await joinRoom('r4');
  await rooms.onClientMessage(ag4, { type: 'share-start' });
  assert.deepEqual(ag4.sent.at(-1), { type: 'share-error', reason: 'busy' });
  assert.deepEqual(pool.boxes.map(b => b.conn.sent[0].rtpPort), [5000, 5004, 5008]);
});

test('share-stop cleans up and frees the port', async () => {
  await startReady();
  await rooms.onClientMessage(a, { type: 'share-stop' });
  assert.deepEqual(a.sent.at(-1), { type: 'share-stopped' });
  assert.deepEqual(c.sent.at(-1), { type: 'share-stopped' });
  assert.equal(janus.calls.filter(x => x[0] === 'detach').length, 2);
  assert.ok(janus.calls.some(([, , b]) => b?.request === 'destroy' && b.id === 5000));
  assert.deepEqual(docker.removed, ['c1']);
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.equal(pool.boxes.at(-1).conn.sent[0].rtpPort, 5000);
});

test('forwarded input reaches agent with from; filechooser only to last sender', async () => {
  const agent = await startReady();
  await input(c, { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }] });
  assert.deepEqual(agent.sent.at(-1), { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }], from: 'customer' });
  await rooms.onAgentMessage(agent, { type: 'filechooser', id: 'f1', multiple: false });
  assert.equal(c.sent.at(-1).type, 'filechooser');
  assert.notEqual(a.sent.at(-1).type, 'filechooser');
  await rooms.onAgentMessage(agent, { type: 'clipboard', text: 'copied' }); // goes to whoever pressed Ctrl+C
  assert.equal(c.sent.at(-1).type, 'clipboard');
  assert.notEqual(a.sent.at(-1).type, 'clipboard');
});

test('browser events are broadcast to both clients', async () => {
  const agent = await startReady();
  const state = { type: 'state', tabs: [{ id: 't1', title: 'Google', url: 'https://www.google.com/' }], activeId: 't1' };
  await rooms.onAgentMessage(agent, state);
  assert.deepEqual(a.sent.at(-1), state);
  assert.deepEqual(c.sent.at(-1), state);
});

test('customer reconnect during share -> new offer and resync', async () => {
  const agent = await startReady();
  await rooms.onClientClose(c);
  const c2 = fakeConn();
  await rooms.onClientMessage(c2, { type: 'join', room: 'r1', role: 'customer', resume: true });
  assert.deepEqual(c2.sent.at(-1), { type: 'share-offer', jsep: { type: 'offer', sdp: 'o' } });
  assert.deepEqual(agent.sent.at(-1), { type: 'resync' });
  assert.ok(janus.calls.some(x => x[0] === 'detach'));
});

test('customer device during share -> resize to agent', async () => {
  const agent = await startReady();
  await rooms.onClientMessage(c, { ...DEVICE, w: 668, h: 302 });
  assert.deepEqual(agent.sent.at(-1), { type: 'resize', w: 668, h: 302 });
});

test('customer grace expiry during share -> share stopped', async () => {
  await startReady();
  await rooms.onClientClose(c);
  mock.timers.tick(30_000); await flush(); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.ok(a.sent.some(m => m.type === 'share-stopped'));
  assert.deepEqual(a.sent.at(-1), { type: 'peer-left' });
});

test('browser agent disconnect -> share-error failed', async () => {
  const agent = await startReady();
  await rooms.onAgentClose(agent);
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'failed' });
  assert.deepEqual(docker.removed, ['c1']);
});

test('same-size device during share (reconnect) -> no resize', async () => {
  const agent = await startReady();
  const before = agent.sent.length;
  await rooms.onClientMessage(c, DEVICE);
  assert.equal(agent.sent.slice(before).some(m => m.type === 'resize'), false);
});

test('a file picker goes to whoever clicked, not to whose mouse passed over the screen last', async () => {
  const agent = await startReady();
  await input(c, { type: 'mouse', phase: 'down', x: 0.5, y: 0.5 });
  await input(a, { type: 'mouse', phase: 'move', x: 0.1, y: 0.1 });
  await rooms.onAgentMessage(agent, { type: 'filechooser', id: 'f1', multiple: false });
  assert.equal(c.sent.at(-1).type, 'filechooser');
  assert.notEqual(a.sent.at(-1).type, 'filechooser');
});

test('leave ends the share for both', async () => {
  await startReady();
  await rooms.onClientMessage(c, { type: 'leave' });
  assert.ok(a.sent.some(m => m.type === 'share-stopped'));
  assert.deepEqual(a.sent.at(-1), { type: 'ended' });
  assert.deepEqual(docker.removed, ['c1']);
});
