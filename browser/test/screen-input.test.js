import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleInput } from '../input.js';

function fake({ page = null } = {}) {
  const got = [], log = name => (...a) => { got.push([name, ...a]); };
  const screen = { touch: log('touch'), mouse: log('mouse'), wheel: log('wheel'), keys: log('keys') };
  const cdp = { send: async (m, p) => { got.push([m, p.type, p.key]); } };
  const tabs = { width: 100, height: 200, focused: async () => page && { cdp }, copy: async s => { got.push(['copy', s]); } };
  return { got, input: m => handleInput(tabs, screen, m) };
}
const D = (...codes) => codes.map(c => [c, true]), U = (...codes) => codes.map(c => [c, false]);

test('touch messages become finger by finger changes', async () => {
  const { got, input } = fake();
  const send = (phase, ...points) => input({ type: 'touch', phase, points: points.map(([id, x, y]) => ({ id, x, y })) });
  await send('start', [0, 0.1, 0.1]);
  await send('start', [0, 0.1, 0.1], [1, 0.5, 0.5]);
  await send('move', [0, 0.2, 0.1], [1, 0.6, 0.5]);
  await send('end', [1, 0.6, 0.5]);
  await send('end');
  assert.deepEqual(got.map(g => g[1]), [[['down', 0, 0.1, 0.1]], [['down', 1, 0.5, 0.5]], [['move', 0, 0.2, 0.1], ['move', 1, 0.6, 0.5]], [['up', 0]], [['up', 1]]]);
  await send('start', [0, 0.1, 0.1]);
  await send('cancel');
  assert.deepEqual(got.at(-1), ['touch', [['cancel']]]);
});

test('a click with Ctrl holds Ctrl on the screen for as long as the button', async () => {
  const { got, input } = fake();
  await input({ type: 'mouse', phase: 'down', x: 0.5, y: 0.25, mods: 2 });
  await input({ type: 'mouse', phase: 'up', x: 0.5, y: 0.25 });
  assert.deepEqual(got, [['keys', D(29)], ['mouse', 'down', 50, 50], ['mouse', 'up', 50, 50], ['keys', U(29)]]);
});

test('keys go to the page while it has the keyboard', async () => {
  const { got, input } = fake({ page: true });
  await input({ type: 'key', phase: 'down', key: 'a', code: 'KeyA' });
  await input({ type: 'key', phase: 'up', key: 'a', code: 'KeyA' });
  assert.deepEqual(got, [['Input.dispatchKeyEvent', 'keyDown', 'a'], ['Input.dispatchKeyEvent', 'keyUp', 'a']]);
});

test("Chrome's own UI gets real keys, never left held down; F12 and lone modifiers don't go through", async () => {
  const { got, input } = fake();
  await input({ type: 'key', phase: 'down', key: 'A', code: 'KeyA', mods: 8 });
  await input({ type: 'key', phase: 'up', key: 'A', code: 'KeyA', mods: 8 });
  await input({ type: 'key', key: 'Enter' }); // no code: the Enter that committed a Korean syllable
  for (const code of ['F12', 'ShiftLeft', 'ControlLeft']) await input({ type: 'key', phase: 'down', key: 'x', code });
  assert.deepEqual(got, [['keys', [...D(42, 30), ...U(30, 42)]], ['keys', [...D(28), ...U(28)]]]);
});

test("text for Chrome's own UI is pasted over what is there; a selection-only change does nothing", async () => {
  const { got, input } = fake();
  await input({ type: 'mouse', phase: 'down', x: 0, y: 0 });
  got.length = 0;
  for (const value of ['안녕', '안녕', '']) await input({ type: 'text', value, selStart: 0, selEnd: 0 });
  const all = [...D(29, 30), ...U(30, 29)];
  assert.deepEqual(got, [['copy', '안녕'], ['keys', [...all, ...D(29, 47), ...U(47, 29)]], ['keys', [...all, ...D(14), ...U(14)]]]);
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
// one finger, an event every 16ms that arrives `late(i)` ms behind; not awaited, as in agent.js
async function dragOver(input, t0, n, late, from = 'customer') {
  const begin = Date.now(), all = [];
  for (let i = 0; i <= n; i++) {
    await sleep(Math.max(0, begin + i * 16 + late(i) - Date.now()));
    all.push(input({ type: 'touch', from, t: t0 + i * 16, phase: i === 0 ? 'start' : i === n ? 'end' : 'move', points: i === n ? [] : [{ id: 0, x: 0.5, y: 0.8 - i * 0.01 }] }));
  }
  return Promise.all(all);
}
test('once the network has been uneven a drag keeps moving through a late stretch, and ends with the finger up', async () => {
  const { got, input } = fake();
  const late = i => (i >= 8 && i < 11 ? (11 - i) * 16 : 0);
  await dragOver(input, 1000, 20, late);
  got.length = 0;
  await dragOver(input, 9000, 25, late);
  const ops = got.flatMap(g => g[1]);
  assert.deepEqual([ops[0][0], ops.at(-1)[0], ops.filter(o => o[0] !== 'move').length], ['down', 'up', 2]);
  const ys = ops.filter(o => o[0] === 'move').map(o => o[3]);
  assert.ok(ys.slice(1).every((y, i) => y <= ys[i]) && ys.length > 18, ys.map(y => y.toFixed(3)).join(' '));
});

test('a second finger takes over from a glide in order', async () => {
  const { got, input } = fake();
  const send = (phase, t, ...ids) => input({ type: 'touch', from: 'customer', phase, t, points: ids.map(id => ({ id, x: 0.5, y: 0.5 + id / 10 + t / 1e6 })) });
  const t0 = 20000;
  const all = [send('start', t0, 0), send('move', t0 + 16, 0), send('start', t0 + 32, 0, 1), send('move', t0 + 48, 0, 1), send('end', t0 + 64, 1), send('end', t0 + 80)];
  await Promise.all(all);
  assert.deepEqual(got.flatMap(g => g[1]).filter(o => o[0] !== 'move').map(o => o.slice(0, 2)), [['down', 0], ['down', 1], ['up', 0], ['up', 1]]);
});
