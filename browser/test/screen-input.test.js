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
