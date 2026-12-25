import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPen } from '../marks.js';

function pen(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  return { sent, p: createPen({ emit: m => sent.push(m), size: () => ({ width: 1000, height: 1000 }) }) };
}

test('a click is one point, known when the button comes up; a hand is never quite still', t => {
  const { sent, p } = pen(t);
  p.down(.5, .25);
  p.move(.504, .25);
  t.mock.timers.tick(100);
  assert.deepEqual(sent, []); // could still become a drag: no ring that then turns into a line
  p.up();
  assert.deepEqual(sent, [{ type: 'mark', id: 0, phase: 'start', points: [[.5, .25]] }]);
});

test('a drag starts as a line at once, from where it was pressed, then goes out in bundles; the end does not wait', t => {
  const { sent, p } = pen(t);
  p.down(0, 0);
  p.move(.1, 0);
  assert.deepEqual(sent, [{ type: 'mark', id: 0, phase: 'start', points: [[0, 0], [.1, 0]] }]);
  p.move(.2, 0.123456); p.move(.3, 0);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(40);
  assert.deepEqual(sent[1], { type: 'mark', id: 0, phase: 'move', points: [[.2, .1235], [.3, 0]] });
  p.move(.4, 0);
  p.up();
  assert.deepEqual(sent.slice(2), [{ type: 'mark', id: 0, phase: 'end', points: [[.4, 0]] }]);
  t.mock.timers.tick(100);
  p.move(.9, .9); // nothing pressed
  t.mock.timers.tick(100);
  assert.equal(sent.length, 3);
});

test('each mark has a number of its own, and never more points in a message than the server takes', t => {
  const { sent, p } = pen(t);
  p.down(0, 0); p.up();
  p.down(0, 0);
  for (let i = 1; i <= 120; i++) p.move(i / 100, 0);
  p.up();
  assert.ok(sent.slice(1).every(m => m.id === 1 && m.points.length <= 50));
  assert.equal(sent.slice(1).flatMap(m => m.points).length, 121);
  assert.equal(sent.at(-1).phase, 'end');
});
