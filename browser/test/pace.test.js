import { test } from 'node:test';
import assert from 'node:assert/strict';
import { touchPacer, createGlide } from '../pace.js';

// One drag: an event every 16ms on the sender's clock, each arriving `delays[i]` ms later. Returns when each is due, from the first.
const ev = (phase, t, from = 'customer') => ({ type: 'touch', phase, from, points: phase === 'end' ? [] : [{ id: 0, x: 0, y: 0 }], t });
function drag(due, delays, { t0 = 1000, from } = {}) {
  let last = 0;
  const out = delays.map((d, i) => {
    const t = t0 + i * 16, now = Math.max(t + d, last);
    return last = Math.max(now, due(ev(i ? 'move' : 'start', t, from), now));
  });
  return out.map((v, i) => v - t0 - i * 16); // how long after the finger
}

test('on a steady network nothing is held back', () => {
  assert.deepEqual(drag(touchPacer(), Array(20).fill(20)), Array(20).fill(20));
});

test('after a late event the drag runs behind by as much as was needed, 15ms at most', () => {
  const lag = drag(touchPacer(), [20, 20, 30, 20, 20, 20, 60, 44, 28, 20, 20]);
  assert.deepEqual(lag.slice(0, 3), [20, 20, 30]);
  assert.ok(lag.slice(3, 6).every(l => l > 29 && l <= 30), String(lag));
  assert.ok(lag.slice(9).every(l => l > 34 && l <= 35), String(lag));
});

test('a tap is not held back, whatever the network was like', () => {
  const due = touchPacer();
  drag(due, [20, 20, 50, 20]);
  assert.equal(due(ev('start', 5000), 5020), 5020);
  assert.equal(due(ev('end', 5080), 5100), 5100);
});

test('it tells how late each side\'s events have been lately, and forgets while the network is steady', () => {
  const due = touchPacer();
  drag(due, Array(20).fill(20));
  assert.equal(due.lateness('customer'), 0);
  drag(due, [20, 20, 60, 44, 28, 20], { t0: 5000 });
  assert.ok(due.lateness('customer') > 39 && due.lateness('customer') <= 40, String(due.lateness('customer')));
  assert.equal(due.lateness('agent'), 0);
  drag(due, Array(1100).fill(20), { t0: 9000 });
  assert.equal(due.lateness('customer'), 0);
});

test('a drag that arrives all at once is played at the speed of the finger', () => {
  const due = touchPacer();
  let now = 2000;
  const at = [0, 1, 2, 3].map(i => now = due(ev(i ? 'move' : 'start', 1000 + i * 60), now));
  assert.deepEqual(at, [2000, 2060, 2120, 2180]);
});

// a glide plays one drag on a 60Hz clock; points as [sent, arrived, y]
function glideOver(points, end, { slack = 0, ahead = 50 } = {}) {
  const g = createGlide({ x: 0.5, y: points[0][2], t: points[0][0] }, points[0][1] - points[0][0]);
  const out = [];
  let next = 1, ended = false;
  for (let now = points[0][1]; now < 3000; now += 16) {
    while (next < points.length && points[next][1] <= now) { g.push({ x: 0.5, y: points[next][2], t: points[next][0] }); next++; }
    if (!ended && end && end[1] <= now) { g.end(end[0]); ended = true; }
    const at = g.at(now, { slack, ahead });
    out.push(at.y);
    if (at.done) return { out, done: now };
  }
  return { out };
}
const line = (n, delay = () => 20) => Array.from({ length: n }, (_, i) => [i * 16, i * 16 + delay(i), 0.8 - i * 0.01]);
const steps = out => out.slice(1).map((y, i) => out[i] - y);

test('glide: a late stretch in the middle of a drag is carried over at the speed of the finger', () => {
  // events 10-13 all arrive with number 13, up to 48ms late
  const pts = line(30, i => (i >= 10 && i < 14 ? 20 + (13 - i) * 16 : 20));
  const s = steps(glideOver(pts, [30 * 16, 30 * 16 + 20]).out).slice(6, 24);
  assert.ok(s.every(d => d > 0.006 && d < 0.014), s.map(d => d.toFixed(4)).join(' '));
});

test('glide: it is where the finger was `slack` ms ago', () => {
  assert.ok(Math.abs(glideOver(line(20), null).out[15] - 0.65) < 0.003);
  assert.ok(Math.abs(glideOver(line(20), null, { slack: 16 }).out[15] - 0.66) < 0.003);
});

test('glide: it does not run on for longer than `ahead` when nothing more comes', () => {
  const { out } = glideOver(line(10), null);
  assert.ok(Math.abs(out.at(-1) - (0.71 - 0.01 * 50 / 16)) < 0.002, String(out.at(-1)));
});

test('glide: a finger that rested before it lifted ends where it was', () => {
  const { out, done } = glideOver(line(10), [500, 520]);
  assert.ok(Math.abs(out.at(-1) - 0.71) < 1e-9, String(out.at(-1)));
  assert.ok(done >= 520 && done < 600);
});

test('glide: a flick is not pulled back at the end (that would stop the page from coasting)', () => {
  const pts = line(8), { out } = glideOver(pts, [8 * 16, 8 * 16 + 60]);
  assert.ok(steps(out).every(d => d >= 0), steps(out).map(d => d.toFixed(4)).join(' '));
});
