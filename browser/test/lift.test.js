import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liftSpeed, GLIDE_MS } from '../lift.js';
import { handleInput } from '../input.js';
import { wait } from './helpers.js';

// one finger going up by 0.01 every 16ms; arrive(i) is when touch i got here
const drag = (n, arrive, lift = n * 16) => ({
  moves: [...Array(n)].map((_, i) => ({ t: i * 16, at: arrive(i), x: 0.5, y: 0.8 - i * 0.01 })),
  up: { t: lift, at: arrive(n) },
});
const speed = d => liftSpeed(d.moves, d.up);

test('touches that came as evenly as they were made need no help', () => {
  assert.equal(speed(drag(10, i => 500 + i * 16)), null);
  assert.equal(speed(drag(10, i => 500 + i * 16 + (i % 2) * 6)), null);
});

test('a burst at the end: the speed is the finger\'s own', () => {
  const v = speed(drag(10, i => 500 + (i < 5 ? i * 16 : 160)));
  assert.ok(Math.abs(v.y - -0.01 / 16) < 1e-6, String(v?.y));
  assert.equal(v.x, 0);
});

test('a finger that had stopped before it lifted has no speed', () => {
  assert.deepEqual(speed(drag(10, i => 500 + (i < 5 ? i * 16 : 160), 300)), { x: 0, y: 0 });
});

test('a tap is never touched', () => {
  assert.equal(liftSpeed([{ t: 0, at: 500, x: 0.5, y: 0.5 }], { t: 80, at: 500 }), null);
});

function fake() {
  const got = [];
  const screen = { touch: ops => { got.push(...ops); } };
  const input = m => handleInput({ width: 100, height: 200 }, screen, { type: 'touch', from: 'customer', ...m });
  const move = i => input({ phase: i ? 'move' : 'start', t: 1000 + i * 16, points: [{ id: 0, x: 0.5, y: 0.8 - i * 0.01 }] });
  return { got, input, move, end: n => input({ phase: 'end', t: 1000 + n * 16, points: [] }) };
}

test('after a burst the finger lifts a moment later, still moving at its own speed; everything before went in at once', async () => {
  const { got, move, end } = fake();
  for (let i = 0; i < 10; i++) move(i);
  end(10);
  assert.equal(got.length, 10);
  assert.ok(got.every(o => o[0] !== 'up'));
  await wait(GLIDE_MS + 60);
  assert.deepEqual(got.at(-1), ['up', 0]);
  const last = got.at(-2);
  assert.ok(Math.abs(last[3] - (0.71 - (GLIDE_MS / 16) * 0.01)) < 0.02, String(last[3]));
});

test('a new touch does not wait for that: the old finger lifts first', () => {
  const { got, input, move, end } = fake();
  for (let i = 0; i < 10; i++) move(i);
  end(10);
  input({ phase: 'start', t: 1200, points: [{ id: 0, x: 0.2, y: 0.2 }] });
  assert.deepEqual(got.slice(-2), [['up', 0], ['down', 0, 0.2, 0.2]]);
  input({ phase: 'end', t: 1230, points: [] });
  assert.deepEqual(got.at(-1), ['up', 0]);
});
