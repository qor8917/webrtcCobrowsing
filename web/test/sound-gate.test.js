import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGate } from '../sound-gate.js';

function gate(t, ua = 'Linux; Android 17') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const g = createGate({ ua }), log = [];
  return { g, log, add: n => g.play(() => log.push('+' + n), () => log.push('-' + n)), take: () => log.splice(0), pass: ms => t.mock.timers.tick(ms) };
}

test('Android: nothing is heard before the microphone is on, whoever asks first; then all of it', t => {
  const { g, add, take } = gate(t);
  add('browser'); g.mic('coming'); add('voice');
  assert.deepEqual(take(), []);
  g.mic('on'); assert.deepEqual(take(), ['+browser', '+voice']);
  add('later'); assert.deepEqual(take(), ['+later']);
});

test('refused: heard all the same; allowed later: silent until Android lets go of the media output, then again', t => {
  const { g, add, take, pass } = gate(t);
  add('voice'); g.mic('none'); assert.deepEqual(take(), ['+voice']);
  g.mic('coming'); assert.deepEqual(take(), [], 'still heard while the question is open');
  g.mic('on'); assert.deepEqual(take(), ['-voice']);
  add('browser'); pass(5400); assert.deepEqual(take(), [], 'one that starts meanwhile would keep the old output');
  pass(200); assert.deepEqual(take(), ['+voice', '+browser']);
  g.mic('on'); pass(60_000); assert.deepEqual(take(), []);
});

test('the microphone is lost and comes back: silent in between, so that no output is made without it', t => {
  const { g, add, take } = gate(t);
  g.mic('on'); add('voice'); take();
  g.mic('coming'); assert.deepEqual(take(), ['-voice']);
  g.mic('on'); assert.deepEqual(take(), ['+voice']);
});

test('no answer for a minute: heard rather than never, and put right once the microphone is there', t => {
  const { g, add, take, pass } = gate(t);
  g.mic('coming'); add('voice'); pass(59_000); assert.deepEqual(take(), []);
  pass(1500); assert.deepEqual(take(), ['+voice']);
  g.mic('on'); pass(5600); assert.deepEqual(take(), ['-voice', '+voice']);
});

test('one that has ended does not come back', t => {
  const { g, add, take, pass } = gate(t);
  const held = add('a'); held.end(); g.mic('on'); assert.deepEqual(take(), []);
  const b = add('b'); assert.equal(g.heard, true); take();
  g.again(); b.end(); assert.equal(g.heard, false); pass(6000); assert.deepEqual(take(), ['-b']);
});

test('elsewhere: at once, whatever the microphone does', t => {
  const { g, add, take } = gate(t, 'Windows NT 10.0');
  add('voice'); g.mic('coming'); g.mic('none'); g.mic('on');
  assert.deepEqual(take(), ['+voice']);
});
