import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRooms } from '../rooms.js';
import { mountpointBody } from '../janus.js';

const CTRL = 1;
const flush = () => new Promise(r => setImmediate(r));
function fakeConn() {
  return { sent: [], closed: false, send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; } };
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
  };
}
function fakeDocker() {
  return {
    created: [], removed: [],
    async createBrowser(o) { this.created.push(o); return 'c' + this.created.length; },
    async removeContainer(id) { this.removed.push(id); },
  };
}

let rooms, janus, docker, a, c;
const DEVICE = { type: 'device', w: 390, h: 668, dpr: 3, ua: 'UA' };

async function joinRoom(id, withDevice = true) {
  const ag = fakeConn(), cu = fakeConn();
  await rooms.onClientMessage(ag, { type: 'join', room: id, role: 'agent' });
  await rooms.onClientMessage(cu, { type: 'join', room: id, role: 'customer' });
  if (withDevice) await rooms.onClientMessage(cu, DEVICE);
  return [ag, cu];
}
async function startReady(id = 'r1', [ag, cu] = [a, c]) {
  await rooms.onClientMessage(ag, { type: 'share-start' });
  const agent = fakeConn();
  await rooms.onAgentMessage(agent, { type: 'hello', sessionId: id, token: 'tok' });
  await rooms.onAgentMessage(agent, { type: 'ready' });
  return agent;
}

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  janus = fakeJanus(); docker = fakeDocker();
  rooms = createRooms({ janus, ctrlHandle: CTRL, docker, makeToken: () => 'tok' });
  [a, c] = await joinRoom('r1');
});
afterEach(() => mock.timers.reset());

test('share-start creates mountpoint and container with customer size', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.deepEqual(janus.calls[0], ['message', CTRL, mountpointBody(5000, 5000)]);
  assert.deepEqual(docker.created[0], { sessionId: 'r1', token: 'tok', rtpPort: 5000, width: 390, height: 668, dpr: 2, ua: 'UA' });
});

test('share-start without customer device -> share-error no-customer', async () => {
  const [ag] = await joinRoom('r2', false);
  await rooms.onClientMessage(ag, { type: 'share-start' });
  assert.deepEqual(ag.sent.at(-1), { type: 'share-error', reason: 'no-customer' });
  assert.equal(docker.created.length, 0);
});

test('hello with wrong token closes agent conn', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  const agent = fakeConn();
  await rooms.onAgentMessage(agent, { type: 'hello', sessionId: 'r1', token: 'nope' });
  assert.equal(agent.closed, true);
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

test('no ready within 15s -> cleanup and share-error timeout', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  mock.timers.tick(15_000); await flush(); await flush();
  assert.deepEqual(docker.removed, ['c1']);
  assert.ok(janus.calls.some(([, , b]) => b?.request === 'destroy' && b.id === 5000));
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'timeout' });
  assert.deepEqual(c.sent.at(-1), { type: 'share-error', reason: 'timeout' });
});

test('container creation failure -> share-error failed and mountpoint destroyed', async () => {
  docker.createBrowser = async () => { throw new Error('No such image'); };
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.deepEqual(a.sent.at(-1), { type: 'share-error', reason: 'failed' });
  assert.ok(janus.calls.some(([, , b]) => b?.request === 'destroy' && b.id === 5000));
  // port is free again
  docker.createBrowser = fakeDocker().createBrowser.bind(docker);
  await rooms.onClientMessage(a, { type: 'share-start' });
  assert.equal(docker.created.at(-1).rtpPort, 5000);
});

test('4th concurrent share -> busy', async () => {
  await rooms.onClientMessage(a, { type: 'share-start' });
  for (const id of ['r2', 'r3']) { const [ag] = await joinRoom(id); await rooms.onClientMessage(ag, { type: 'share-start' }); }
  const [ag4] = await joinRoom('r4');
  await rooms.onClientMessage(ag4, { type: 'share-start' });
  assert.deepEqual(ag4.sent.at(-1), { type: 'share-error', reason: 'busy' });
  assert.deepEqual(docker.created.map(o => o.rtpPort), [5000, 5001, 5002]);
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
  assert.equal(docker.created.at(-1).rtpPort, 5000);
});

test('forwarded input reaches agent with from; filechooser only to last sender', async () => {
  const agent = await startReady();
  await rooms.onClientMessage(c, { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }] });
  assert.deepEqual(agent.sent.at(-1), { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.5, id: 0 }], from: 'customer' });
  await rooms.onAgentMessage(agent, { type: 'filechooser', id: 'f1', multiple: false });
  assert.equal(c.sent.at(-1).type, 'filechooser');
  assert.notEqual(a.sent.at(-1).type, 'filechooser');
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

test('capture dpr is clamped so the scaled viewport fits the 2000px virtual screen in either orientation', async () => {
  await rooms.onClientMessage(c, { ...DEVICE, w: 600, h: 1100, dpr: 3 });
  await rooms.onClientMessage(a, { type: 'share-start' });
  const { width, height, dpr } = docker.created[0];
  assert.ok(Math.max(width, height) * dpr <= 2000, `${width}x${height}@${dpr}`);
  assert.ok(dpr >= 1);
});

test('device bigger than the screen at the share dpr during share -> no resize', async () => {
  const agent = await startReady();           // 390x668 @2 -> 1336 fits
  const before = agent.sent.length;
  await rooms.onClientMessage(c, { ...DEVICE, w: 1200, h: 668 }); // 2400 at dpr 2: off screen
  assert.equal(agent.sent.slice(before).some(m => m.type === 'resize'), false);
});
