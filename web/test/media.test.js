import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWatch } from '../media.js';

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
