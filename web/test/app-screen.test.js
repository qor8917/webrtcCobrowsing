import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppScreen } from '../app-screen.js';

function setup() {
  const app = [], sent = [], states = [], win = {};
  const s = createAppScreen({ send: m => sent.push(m), bridge: { postMessage: t => app.push(JSON.parse(t)) }, win, changed: (on, why) => states.push(why ? [on, why] : [on]) });
  return { s, app, sent, states, from: m => win.cobrowseApp(m) };
}

test('the app captures and connects; the page only carries its offer and the answer', () => {
  const { s, app, sent, states, from } = setup();
  s.start(); s.start();
  assert.deepEqual(app, [{ type: 'screen-start' }], 'once');
  from({ type: 'offer', sdp: 'o' });
  assert.deepEqual(sent, [{ type: 'screen-publish', n: 1, jsep: { type: 'offer', sdp: 'o' } }, { type: 'call-ice', target: 'screen', candidate: null }]);
  s.onMessage({ type: 'screen-answer', n: 1, jsep: { type: 'answer', sdp: 'a' } });
  assert.deepEqual(app.at(-1), { type: 'screen-answer', sdp: 'a' });
  assert.equal(s.on, false);
  from({ type: 'on' }); from({ type: 'on' });
  assert.equal(s.on, true);
  from({ type: 'offer', sdp: 'o2' }); // the network changed: a new connection
  s.onMessage({ type: 'screen-answer', n: 1, jsep: { type: 'answer', sdp: 'late' } });
  assert.notEqual(app.at(-1).sdp, 'late');
  s.stop();
  assert.deepEqual(app.at(-1), { type: 'screen-stop' });
  from({ type: 'off' });
  assert.deepEqual(sent.at(-1), { type: 'screen', on: false });
  assert.deepEqual(states, [[true], [false]]);
});

test('refused, or the room is a new one', () => {
  const { s, app, sent, states, from } = setup();
  s.start(); from({ type: 'off', why: 'denied' });
  assert.deepEqual(states, [[false, 'denied']]);
  assert.equal(sent.length, 0, 'nothing was ever shown');
  s.start(); from({ type: 'offer', sdp: 'o' }); from({ type: 'on' });
  s.onMessage({ type: 'joined', published: true });
  assert.equal(app.at(-1).type, 'screen-start');
  s.onMessage({ type: 'joined', published: false });
  assert.deepEqual(app.at(-1), { type: 'screen-again' });
});

test('what the other side draws is for the app to show, over whatever the person has open', () => {
  const { s, app, from } = setup();
  const mark = { type: 'mark', id: 2, phase: 'start', points: [[.5, .5]] };
  s.onMessage(mark);
  assert.deepEqual(app, [], 'nothing is shared');
  s.start(); from({ type: 'offer', sdp: 'o' }); from({ type: 'on' });
  s.onMessage(mark);
  assert.deepEqual(app.at(-1), mark);
});

test('marks: the app is asked with every offer whether the phone shows them, and the server told', () => {
  const sent = [], app = [], win = {}, shown = [];
  const s = createAppScreen({ send: m => sent.push(m), bridge: { postMessage: t => app.push(JSON.parse(t).type) }, win, changed() {}, asks: true, onShown: f => shown.push(f) });
  s.start();
  win.cobrowseApp({ type: 'offer', sdp: 'x' });
  assert.ok(app.includes('settings-look'));
  win.cobrowseApp({ type: 'settings', overlay: false });
  assert.deepEqual(sent.at(-1), { type: 'screen-marks', on: false });
  win.cobrowseApp({ type: 'on' });
  app.length = 0; shown[0](); assert.deepEqual(app, ['settings-look'], 'back from the settings');
  win.cobrowseApp({ type: 'off' });
  app.length = 0; shown[0](); assert.deepEqual(app, []);
  sent.length = 0; win.cobrowseApp({ type: 'settings', overlay: false }); assert.deepEqual(sent, []);
});

test('what went wrong on the phone goes into the log', () => {
  const { sent, from } = setup();
  from({ type: 'trouble', detail: 'x'.repeat(900) });
  assert.deepEqual(sent, [{ type: 'screen-trouble', detail: 'x'.repeat(300) }]);
});

test('how the phone sends its screen goes into the log', () => {
  const { sent, from } = setup();
  from({ type: 'sends', detail: 'H264 c2.qti.avc.encoder' });
  assert.deepEqual(sent, [{ type: 'screen-sends', detail: 'H264 c2.qti.avc.encoder' }]);
});
