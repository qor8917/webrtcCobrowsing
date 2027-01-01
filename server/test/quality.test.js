import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuality, STEPS } from '../quality.js';

const GOOD = { loss: 0, delay: 5 }, BAD = { loss: 8, delay: 5 }, AWFUL = { loss: 30 };
function line() {
  let t = 0;
  const q = createQuality({ now: () => t });
  // one report a second; the level after each
  const feed = (r, seconds) => Array.from({ length: seconds }, () => { t += 1000; q.report(r); return q.level; });
  return { q, feed };
}

test('the steps only ever go down, and start at what a good line gets', () => {
  assert.deepEqual([STEPS[0].screen, STEPS[0].face], [1500, 1000]);
  for (let i = 1; i < STEPS.length; i++) assert.ok(STEPS[i].screen <= STEPS[i - 1].screen && STEPS[i].face <= STEPS[i - 1].face);
});

test('one bad second is nothing; two in a row are one step, and the step gets time to work', () => {
  const { feed } = line();
  assert.deepEqual(feed(BAD, 1), [0]);
  assert.deepEqual(feed(GOOD, 1), [0]);
  assert.deepEqual(feed(BAD, 5), [0, 1, 1, 1, 2]);
});

test('delay alone counts too, and a report without a delay does not break the row', () => {
  const { feed } = line();
  assert.deepEqual([...feed({ loss: 0, delay: 200 }, 1), ...feed({ loss: 0 }, 1), ...feed({ loss: 0, delay: 200 }, 1)], [0, 0, 1]);
});

test('a line that falls apart is two steps at once, down to the last step and no further', () => {
  const { feed } = line();
  assert.deepEqual(feed(AWFUL, 8), [2, 2, 4, 4, 4, 4, 4, 4]);
});

test('losing half of everything is three steps at once: sound first', () => {
  const { feed } = line();
  assert.deepEqual(feed({ loss: 50 }, 3), [3, 3, 4]);
});

test('ten good seconds are one step up', () => {
  const { feed } = line();
  feed(AWFUL, 1);
  assert.deepEqual(feed(GOOD, 22).join(''), '2'.repeat(9) + '1'.repeat(10) + '000');
});

test('a step up that fails is tried again later and later, at most a minute; one that holds forgets that', () => {
  const { q, feed } = line();
  const upAfter = () => { let n = 0; const from = q.level; while (q.level === from) { feed(GOOD, 1); n++; } return n; };
  feed(BAD, 2);
  const waits = [];
  for (let i = 0; i < 5; i++) { waits.push(upAfter()); while (q.level === 0) feed(BAD, 1); }
  assert.deepEqual(waits, [10, 20, 40, 60, 60]);
  upAfter();
  feed(GOOD, 40);
  while (q.level === 0) feed(BAD, 1);
  assert.equal(upAfter(), 10);
});

const GONE = { loss: 100 };
test('the line was gone for a while and is good again: the picture is as before within seconds', () => {
  const { q, feed } = line();
  feed(GONE, 10);
  assert.equal(q.level, 4);
  assert.deepEqual(feed({ loss: 60, delay: 600 }, 2), [4, 4], 'what was lost shows in the first seconds');
  assert.deepEqual(feed(GOOD, 4), [4, 4, 0, 0]);
});

test('a line that was narrow before it was gone stays at its step', () => {
  const { q, feed } = line();
  feed(BAD, 2);
  feed(GONE, 5);
  feed(GOOD, 3);
  assert.equal(q.level, 1);
});

test('gone again right after the picture came back: slowly this time', () => {
  const { q, feed } = line();
  feed(GONE, 5); feed(GOOD, 3);
  assert.equal(q.level, 0);
  feed(GONE, 5); feed(GOOD, 8);
  assert.equal(q.level, 4);
});

test('bad for long after it was gone: slow up as ever', () => {
  const { q, feed } = line();
  feed(GONE, 3); feed(BAD, 20); feed(GOOD, 5);
  assert.equal(q.level, 4);
});
