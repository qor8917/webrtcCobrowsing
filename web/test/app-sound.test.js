import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSound } from '../app-sound.js';

function started(t, { voice = true, hidden = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const app = [], sent = [], before = [], win = { cobrowseApp: m => before.push(m) };
  let restarts = 0, notes = 0, back;
  const call = { voice, restartVoice: () => { restarts++; return new Promise(f => { back = f; }); } }, doc = { hidden };
  const sound = startSound({ send: m => sent.push(m), call: () => call, onQuiet: () => notes++, bridge: { postMessage: s => app.push(JSON.parse(s)) }, win, doc });
  return { app, sent, before, call, doc, sound, says: m => win.cobrowseApp({ type: 'sound', mode: 'call', uses: ['voice'], aec: true, ...m }), other: m => win.cobrowseApp(m), restarts: () => restarts, notes: () => notes, back: () => back(), pass: ms => t.mock.timers.tick(ms) };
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

const tick = () => new Promise(f => setImmediate(f));

test('the voice goes by the media volume during a call: started again once, and the person told if that did not help', async t => {
  const s = started(t), bad = { uses: ['media'] };
  s.says(bad); assert.equal(s.restarts(), 0, 'once can be a sound of another app that just ends');
  s.says(bad); assert.equal(s.restarts(), 1);
  assert.equal(s.sent.at(-1).repair, 'begins');
  s.says(bad); s.says(bad); assert.equal(s.notes(), 0, 'silent meanwhile');
  s.back(); await tick();
  for (let i = 0; i < 9; i++) s.says(bad);
  assert.equal(s.restarts(), 1);
  assert.deepEqual(s.sent.at(-1), { type: 'sound', mode: 'call', uses: ['media'], aec: true, repair: 'done' });
  assert.equal(s.notes(), 1);
});

test('started again and right: said to the server, not to the person', async t => {
  const s = started(t);
  s.says({ uses: ['media'] }); s.says({ uses: ['media'] }); s.back(); await tick();
  s.says(); s.says();
  assert.deepEqual(s.sent.at(-1), { type: 'sound', mode: 'call', uses: ['voice'], aec: true, repair: 'done' });
  assert.equal(s.notes(), 0);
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

const settled = p => { let r; p.then(() => { r = true; }); return () => r === true; };

test('ready: as soon as the phone is in call mode, no longer', async t => {
  const s = started(t, { voice: false }), done = settled(s.sound.ready());
  assert.deepEqual(s.app, [{ type: 'sound-look' }]);
  s.says({ mode: 'normal', uses: [] }); s.pass(700); await tick(); assert.equal(done(), false);
  s.says({ uses: [] }); s.pass(100); await tick(); assert.equal(done(), true);
  assert.deepEqual(s.sent, [], 'nobody is heard yet');
  s.call.voice = true; s.says();
  assert.equal(s.sent[0].waited, 800);
});

test('ready: in call mode already: at once', async t => {
  const s = started(t, { voice: false }), done = settled(s.sound.ready());
  s.says({ uses: [] }); s.pass(100); await tick(); assert.equal(done(), true);
});

test('ready: no answer for two seconds: heard rather than never', async t => {
  const s = started(t, { voice: false }), done = settled(s.sound.ready());
  s.pass(1900); await tick(); assert.equal(done(), false);
  s.pass(100); await tick(); assert.equal(done(), true);
});

test('gone: when no media output is left, or after two and a half seconds', async t => {
  const s = started(t, { voice: false });
  let done = settled(s.sound.gone());
  s.says({ uses: ['media'] }); s.pass(900); await tick(); assert.equal(done(), false);
  s.says({ uses: [] }); s.pass(300); await tick(); assert.equal(done(), true);
  done = settled(s.sound.gone()); s.says({ uses: ['media'] });
  s.pass(2700); await tick(); assert.equal(done(), true);
});
