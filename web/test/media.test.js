import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWatch, createNudge, createMend } from '../media.js';

let n0 = 0; // our own small picture plays on
const track = (o = {}) => ({ enabled: true, muted: false, readyState: 'live', ...o });
const fine = { type: 'media', hidden: false, camera: 'live', sending: true, receiving: true, playing: true, self: true };

test('says how the camera and both pictures do, only when it changes; one slow second is no change', () => {
  const look = createWatch();
  assert.equal(look({ hidden: false, track: track(), sent: 0, got: 0, shown: 0, mine: n0++ }), null, 'nothing to compare with yet');
  assert.deepEqual(look({ hidden: false, track: track(), sent: 20, got: 20, shown: 20, mine: n0++ }), fine);
  assert.equal(look({ hidden: false, track: track(), sent: 40, got: 40, shown: 40, mine: n0++ }), null);
  assert.equal(look({ hidden: false, track: track(), sent: 40, got: 60, shown: 60, mine: n0++ }), null);
  assert.deepEqual(look({ hidden: false, track: track(), sent: 40, got: 80, shown: 80, mine: n0++ }), { ...fine, sending: false });
  assert.deepEqual(look({ hidden: false, track: track(), sent: 60, got: 100, shown: 100, mine: n0++ }), fine);
});

test('why a camera is still: page in the background, taken by the phone, gone, or turned off by the person', () => {
  const look = createWatch();
  let n = 0;
  const go = o => { n += 20; return look({ hidden: false, track: track(), sent: n, got: n, shown: n, mine: n0++, ...o }); };
  go(); go();
  assert.equal(go({ hidden: true }).hidden, true);
  assert.equal(go({ track: track({ muted: true }) }).camera, 'muted');
  assert.equal(go({ track: track({ readyState: 'ended' }) }).camera, 'ended');
  assert.equal(go({ track: track({ enabled: false }) }).camera, 'off');
});

test('a new connection counts from zero again: that is not a standstill', () => {
  const look = createWatch();
  look({ hidden: false, track: track(), sent: 0, got: 0, shown: 0, mine: n0++ });
  look({ hidden: false, track: track(), sent: 500, got: 500, shown: 500, mine: n0++ });
  assert.equal(look({ hidden: false, track: track(), sent: 5, got: 5, shown: 5, mine: n0++ }), null);
});

test('frames come in but the browser does not play them (an in-app browser waiting for a tap)', () => {
  const look = createWatch();
  for (const n of [0, 20, 40]) look({ hidden: false, track: track(), sent: n, got: n, shown: 0, mine: n0++ });
  assert.equal(look({ hidden: false, track: track(), sent: 60, got: 60, shown: .5, mine: n0++ }).playing, true);
  look({ hidden: false, track: track(), sent: 80, got: 80, shown: .5, mine: n0++ });
  const m = look({ hidden: false, track: track(), sent: 100, got: 100, shown: .5, mine: n0++ });
  assert.deepEqual([m.receiving, m.playing], [true, false]);
});

// Naver's in-app browser: back on the screen, camera and connection fine, yet both videos stay where they were
function screen() {
  const log = [];
  return { log, currentTime: 5, seen: true, getClientRects() { return this.seen ? [1] : []; }, live: 'stream',
    get srcObject() { return this.live; }, set srcObject(v) { this.live = v; log.push(v ? 'attach' : 'detach'); } };
}

test('a video that stands still though its picture is there is played again, then attached anew, less and less often', () => {
  const v = screen(), nudge = createNudge(v, () => v.log.push('play'));
  nudge(true);
  assert.deepEqual(v.log, []);
  nudge(true);
  assert.deepEqual(v.log, ['play']);
  nudge(true); nudge(true);
  assert.deepEqual(v.log, ['play', 'play', 'detach', 'attach', 'play']);
  assert.equal(v.srcObject, 'stream');
  v.log.length = 0;
  for (let i = 0; i < 60; i++) nudge(true);
  assert.ok(v.log.filter(x => x === 'attach').length <= 3, 'no flicker for ever');
  v.currentTime = 6; nudge(true); v.log.length = 0;
  nudge(true);
  assert.deepEqual(v.log, ['play'], 'it moved in between: from the start');
});

test('a video with nothing to show, or that nobody sees, is left alone', () => {
  const v = screen(), nudge = createNudge(v, () => v.log.push('play'));
  for (let i = 0; i < 9; i++) nudge(false);
  v.seen = false;
  for (let i = 0; i < 9; i++) nudge(true);
  v.seen = true; v.live = null;
  for (let i = 0; i < 9; i++) nudge(true);
  assert.deepEqual(v.log, []);
});

// ---- back from a screen share, a phone's camera says it is on, and yet no picture goes out ----
const looks = (mend, n, o) => Array.from({ length: n }, () => mend({ can: true, sent: 100, source: 100, limited: false, ...o })?.how ?? null);

test('a camera that is on but sends nothing: opened again after 2 seconds, then once a new connection', () => {
  const mend = createMend();
  assert.deepEqual(looks(mend, 9), [null, null, 'camera', null, null, null, null, null, 'connection']);
  assert.ok(!looks(mend, 200).includes('connection'), 'a new connection interrupts the voice: not over and over');
});

test('a stall after a new connection does not bring the next one at once, a later one does', () => {
  const mend = createMend();
  looks(mend, 9);
  mend({ can: true, sent: 3, source: 3 });
  assert.ok(!looks(mend, 30, { sent: 3 }).includes('connection'));
  for (let i = 4; i < 20; i++) mend({ can: true, sent: i, source: i });
  assert.ok(looks(mend, 10, { sent: 19 }).includes('connection'));
});

test('nothing is mended while pictures go out, nobody could send any, or the line is too weak for them', () => {
  const mend = createMend();
  for (let i = 0; i < 30; i++) assert.equal(mend({ can: true, sent: i, source: i }), null);
  assert.deepEqual(looks(mend, 30, { can: false }).filter(Boolean), []);
  assert.equal(mend({ can: true, sent: 100, source: 100 }), null, 'counted from the return on');
  const weak = createMend();
  for (let i = 0; i < 30; i++) assert.equal(weak({ can: true, sent: 5, source: i, limited: true }), null);
});

test('it says whether the camera or the sending stands still; an old word about the line does not hide a camera that does', () => {
  const still = createMend(), moving = createMend();
  let a, b;
  for (let i = 0; i < 3; i++) { a = still({ can: true, sent: 5, source: 9, limited: true }); b = moving({ can: true, sent: 5, source: i }); }
  assert.deepEqual([a, b], [{ how: 'camera', source: false }, { how: 'camera', source: true }]);
});
