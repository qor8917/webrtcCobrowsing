import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSound } from '../app-sound.js';

function started(t, { voice = true, hidden = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const app = [], sent = [], before = [], win = { cobrowseApp: m => before.push(m) };
  let restarts = 0;
  const call = { voice, restartVoice: async () => { restarts++; } }, doc = { hidden };
  startSound({ send: m => sent.push(m), call: () => call, bridge: { postMessage: s => app.push(JSON.parse(s)) }, win, doc });
  return { app, sent, before, call, doc, says: m => win.cobrowseApp({ type: 'sound', mode: 'call', uses: ['voice'], aec: true, ...m }), other: m => win.cobrowseApp(m), restarts: () => restarts, pass: ms => t.mock.timers.tick(ms) };
}

test('while the other side is heard the app is asked how, and the server told once for each change', t => {
  const s = started(t);
  s.pass(9000);
  assert.deepEqual(s.app, Array(3).fill({ type: 'sound-look' }));
  s.says(); s.says();
  assert.deepEqual(s.sent, [{ type: 'sound', mode: 'call', uses: ['voice'], aec: true }]);
  assert.equal(s.restarts(), 0);
});

test('nobody is heard yet, or the page is behind another app: not asked', t => {
  const s = started(t, { voice: false });
  s.pass(9000); assert.deepEqual(s.app, []);
  s.call.voice = true; s.doc.hidden = true;
  s.pass(9000); assert.deepEqual(s.app, []);
});

test('the voice goes by the media volume during a call: started again, twice at most', t => {
  const s = started(t), bad = { uses: ['media'] };
  s.says(bad); assert.equal(s.restarts(), 0, 'once can be a sound of another app that just ends');
  s.says(bad); assert.equal(s.restarts(), 1);
  s.says(bad); s.says(bad); assert.equal(s.restarts(), 1, 'silent meanwhile');
  s.pass(10_000);
  for (let i = 0; i < 9; i++) { s.says(bad); s.pass(10_000); }
  assert.equal(s.restarts(), 2);
});

test('the phone is not in a call by its own account, or both are heard: starting again would not help', t => {
  const s = started(t);
  for (let i = 0; i < 3; i++) s.says({ mode: 'normal', uses: ['media'] });
  for (let i = 0; i < 3; i++) s.says({ uses: ['media', 'voice'] });
  assert.equal(s.restarts(), 0);
});

test('what the app says of other things still arrives', t => {
  const s = started(t);
  s.other({ type: 'on' });
  assert.deepEqual(s.before, [{ type: 'on' }]);
});

test('put right once and wrong again after the microphone was lost: put right again', t => {
  const s = started(t), bad = { uses: ['media'] };
  for (let i = 0; i < 3; i++) { s.says(bad); s.says(bad); s.pass(10_000); s.says(); }
  assert.equal(s.restarts(), 3);
});
