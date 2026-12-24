import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { startCompositor, screenSize } from '../compositor.js';

function fakeSpawn() {
  const p = new EventEmitter();
  p.stdin = new PassThrough();
  p.stdout = new PassThrough();
  p.kill = () => setImmediate(() => p.emit('exit', null, 'SIGTERM'));
  const fn = (cmd, args) => { p.args = args; return p; };
  const sent = () => (p.stdin.read() ?? '').toString().split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { p, fn, sent };
}
const tick = () => new Promise(r => setTimeout(r, 20));
async function started(opts = {}) {
  const sp = fakeSpawn();
  const pending = startCompositor({ width: 391, height: 667 }, { spawnFn: sp.fn, ...opts });
  sp.p.stdout.write('ready wayl');
  sp.p.stdout.write('and-7\n'); // a line can arrive in pieces
  return { ...sp, comp: await pending };
}

test('starts the pipeline at an even size and reports its Wayland socket', async () => {
  const { p, comp } = await started();
  assert.deepEqual(p.args.slice(-2), ['392', '668']);
  assert.equal(comp.display, 'wayland-7');
});

test("a phone gets a screen of its own shape, but never narrower than Chrome's smallest window: pages are zoomed to make up for it", () => {
  assert.deepEqual(screenSize(390, 844), { width: 500, height: 1082, zoom: 500 / 390 });
  assert.deepEqual(screenSize(1281, 721), { width: 1282, height: 722, zoom: 1 });
  assert.deepEqual(screenSize(200, 2000), { width: 500, height: 4096, zoom: 2.5 }); // the encoder's limit
});

test('resize and start send one JSON line each', async () => {
  const { comp, sent } = await started();
  comp.resize(667, 391);
  comp.start({ host: 'janus', port: 5000 });
  assert.deepEqual(sent(), [{ size: [668, 392] }, { dest: ['janus', 5000] }]);
});

test('mouse, touch, wheel and keys go to the screen as one JSON line each', async () => {
  const { comp, sent } = await started();
  comp.mouse('down', 10, 20);
  comp.touch([['down', 0, 0.5, 0.25]]);
  comp.wheel(10, 20, 100);
  comp.keys([[30, true], [30, false]]);
  assert.deepEqual(sent(), [{ mouse: ['down', 10, 20] }, { touch: [['down', 0, 0.5, 0.25]] }, { wheel: [10, 20, 100] }, { keys: [[30, true], [30, false]] }]);
});

test('a pipeline that dies while sharing calls onExit', async () => {
  let died = 0;
  const { p } = await started({ onExit: () => died++ });
  p.emit('exit', 1, null);
  assert.equal(died, 1);
});

test('stop() is not a death', async () => {
  let died = 0;
  const { comp } = await started({ onExit: () => died++ });
  comp.stop();
  await tick();
  assert.equal(died, 0);
});

test('a pipeline that dies before it is ready rejects', async () => {
  const { p, fn } = fakeSpawn();
  const pending = startCompositor({ width: 390, height: 668 }, { spawnFn: fn, onExit: () => assert.fail('not started yet') });
  p.emit('exit', 1, null);
  await assert.rejects(pending, /compositor did not start/);
});

test('a pipeline that never gets ready rejects', async () => {
  const { fn } = fakeSpawn();
  await assert.rejects(startCompositor({ width: 390, height: 668 }, { spawnFn: fn, timeoutMs: 10 }), /compositor did not start/);
});
