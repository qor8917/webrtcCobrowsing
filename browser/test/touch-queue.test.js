import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleInput } from '../input.js';

// Chrome acks a touch only after its next frame (~17ms) and phones send one every ~17ms (or faster):
// waiting for each ack before sending the next one builds a queue that grows for the whole drag.
test('touches are sent in order without waiting for the previous ack', async () => {
  const sent = [];
  const cdp = { send: (m, p) => { sent.push({ type: p.type, at: Date.now() }); return new Promise(r => setTimeout(r, 50)); } };
  const t0 = Date.now(), dims = { width: 100, height: 100 };
  const msgs = [{ phase: 'start', points: [{ x: 0.5, y: 0.5, id: 1 }], t: 1000 },
    ...[1, 2, 3, 4].map(i => ({ phase: 'move', points: [{ x: 0.5, y: 0.5 - i * 0.05, id: 1 }], t: 1000 })),
    { phase: 'end', points: [], t: 1000 }];
  const done = msgs.map(m => handleInput(cdp, { type: 'touch', ...m }, dims));
  await Promise.all(done);
  assert.deepEqual(sent.map(s => s.type), ['touchStart', 'touchMove', 'touchMove', 'touchMove', 'touchMove', 'touchEnd']);
  assert.ok(sent.at(-1).at - t0 < 40, `last touch sent ${sent.at(-1).at - t0}ms after arrival`);
});
