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

test('a silent stand-in for the microphone: heard; the real one later: silent until Android lets go of the media output, then again', t => {
  const { g, add, take, pass } = gate(t);
  add('voice'); assert.deepEqual(take(), []);
  g.mic('stand-in'); assert.deepEqual(take(), ['+voice']);
  g.mic('coming'); assert.deepEqual(take(), [], 'still heard while the question is open again');
  g.mic('on'); assert.deepEqual(take(), ['-voice']);
  add('browser'); pass(5400); assert.deepEqual(take(), [], 'one that starts meanwhile would keep the old output');
  pass(200); assert.deepEqual(take(), ['+voice', '+browser']);
});

test('the microphone is lost and comes back: silent in between, so that no output is made without it', t => {
  const { g, add, take } = gate(t);
  g.mic('on'); add('voice'); take();
  g.mic('coming'); assert.deepEqual(take(), ['-voice']);
  g.mic('on'); assert.deepEqual(take(), ['+voice']);
});

test('the question stays open: nothing is heard before it is answered', t => {
  const { g, add, take, pass } = gate(t);
  g.mic('coming'); add('voice'); pass(600_000); assert.deepEqual(take(), []);
  g.mic('on'); assert.deepEqual(take(), ['+voice']);
});

test('one that has ended does not come back', t => {
  const { g, add, take, pass } = gate(t);
  const held = add('a'); held.end(); g.mic('on'); assert.deepEqual(take(), []);
  const b = add('b'); assert.equal(g.heard, true); take();
  g.again(); b.end(); assert.equal(g.heard, false); pass(6000); assert.deepEqual(take(), ['-b']);
});

test('elsewhere: at once, whatever the microphone does', t => {
  const { g, add, take } = gate(t, 'Windows NT 10.0');
  add('voice'); g.mic('coming'); g.mic('stand-in'); g.mic('on');
  assert.deepEqual(take(), ['+voice']);
});

// our app: ready and gone answer when told to
function asked(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log = [], open = { ready: [], gone: [] }, hook = k => () => new Promise(f => open[k].push(f));
  const g = createGate({ ua: 'Linux; Android 17', ready: hook('ready'), gone: hook('gone') });
  const tick = () => new Promise(f => setImmediate(f));
  return { g, log, open, tick, add: n => g.play(() => log.push('+' + n), () => log.push('-' + n)), take: () => log.splice(0), pass: async ms => { t.mock.timers.tick(ms); await tick(); } };
}

test('our app: the microphone alone is not enough, the phone has to be in its call mode', async t => {
  const { g, open, tick, add, take } = asked(t);
  add('voice'); g.mic('on'); await tick(); assert.deepEqual(take(), []);
  open.ready[0](); await tick(); assert.deepEqual(take(), ['+voice']);
  add('browser'); assert.deepEqual(take(), ['+browser'], 'it is in call mode already');
});

test('our app: an answer about a microphone that is gone again counts for nothing', async t => {
  const { g, open, tick, add, take } = asked(t);
  add('voice'); g.mic('on'); g.mic('coming'); g.mic('on');
  open.ready[0](); await tick(); assert.deepEqual(take(), []);
  open.ready[1](); await tick(); assert.deepEqual(take(), ['+voice']);
});

test('our app: a stand-in does not wait for a call mode that will not come', async t => {
  const { g, add, take } = asked(t);
  add('voice'); g.mic('stand-in'); assert.deepEqual(take(), ['+voice']);
});

test('our app: again only after the media output is gone, and says when', async t => {
  const { g, open, tick, add, take, pass } = asked(t);
  add('voice'); g.mic('on'); open.ready[0](); await tick(); take();
  let back = false; g.again().then(() => { back = true; });
  assert.deepEqual(take(), ['-voice']);
  await pass(5600); assert.deepEqual(take(), []); assert.equal(back, false);
  open.gone[0](); await tick(); assert.deepEqual(take(), ['+voice']); assert.equal(back, true);
});
