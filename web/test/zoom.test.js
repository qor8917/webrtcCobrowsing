import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizes, nextLevel } from '../zoom.js';

test('the button goes 1, 2, 3 and round again; anything else counts as 1', () => {
  assert.deepEqual([1, 2, 3, undefined, 'x'].map(nextLevel), [2, 3, 1, 2, 2]);
});
test('a customer\'s page looks the same however large the phone is set to show things', () => {
  const at = (w, h, level = 1) => sizes({ level, width: w, height: h, screen: Math.min(w, h) });
  assert.equal(at(390, 800).z, 1);
  assert.ok(Math.abs(320 / at(320, 656).z - 390) < 1, 'a phone set to a large display: as wide in our units');
  assert.equal(at(820, 1180).z, 1, 'a tablet is not blown up');
  assert.ok(at(390, 800, 2).z > 1.15 && at(390, 800, 3).z > at(390, 800, 2).z);
});
test('what is left of the page after enlarging decides on the narrow layout', () => {
  const of = level => sizes({ level, width: 390, height: 800, screen: 390 });
  assert.deepEqual([of(1).narrow, of(3).narrow], [false, true]);
  assert.equal(sizes({ level: 3, width: 390, height: 640, screen: 390 }).short, true);
});
test('an agent has no levels: the page stays as the device shows it', () => {
  assert.equal(sizes({ level: 3, width: 320, height: 600, screen: 320, agent: true }).z, 1);
});
