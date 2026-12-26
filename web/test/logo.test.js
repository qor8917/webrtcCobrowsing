import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pose, TURN, EVERY } from '../logo.js';

const close = (a, b) => [...a.turn, a.apart].forEach((v, i) => assert.ok(Math.abs(v - [...b.turn, b.apart][i]) < 1e-9, `${i}: ${v}`));

test('the logo turns once, then stands still as in its picture until the next turn', () => {
  const still = pose(TURN);
  assert.ok(still.rest);
  close(pose(EVERY - 1), still);
  assert.ok(pose(EVERY + TURN / 2).turn[1] !== still.turn[1]);
  const round = pose(TURN - 1e-6).turn[1] - pose(0).turn[1];
  assert.ok(Math.abs(round - 2 * Math.PI) < 1e-3, 'a whole turn: no jump when it comes to rest');
});

test('while it rings it does not rest, and has no seam', () => {
  for (let t = 0; t < 2 * TURN; t += 50) assert.ok(!pose(t, true).rest);
  const a = pose(TURN - 1e-6, true), b = pose(TURN, true);
  assert.ok(Math.abs(a.turn[1] - b.turn[1] - 2 * Math.PI) < 1e-3);
  assert.ok(Math.abs(a.apart - b.apart) < 1e-3);
});

test('the two never cut through each other', () => {
  for (let t = 0; t < EVERY; t += 10) for (const r of [true, false]) assert.ok(pose(t, r).apart <= .15 && pose(t, r).apart >= -.3);
});
