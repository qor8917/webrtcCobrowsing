import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeter } from '../net.js';

// what getStats() gives, as far as it is used
const stats = ({ r, l, rtt = 0, n = 0 }) => new Map(Object.entries({
  v: { type: 'inbound-rtp', kind: 'video', packetsReceived: r, packetsLost: l },
  a: { type: 'inbound-rtp', kind: 'audio', packetsReceived: 0, packetsLost: 0 },
  p: { type: 'candidate-pair', nominated: true, totalRoundTripTime: rtt, responsesReceived: n },
  other: { type: 'candidate-pair', nominated: false, totalRoundTripTime: 99, responsesReceived: 1 },
}));

test('loss is what went missing since the last time, in percent; the first look has nothing to compare', () => {
  const m = createMeter(), pc = {};
  assert.equal(m(pc, stats({ r: 1000, l: 50 })), null);
  assert.deepEqual(m(pc, stats({ r: 1090, l: 60 })), { loss: 10 });
  // late ones that turned up after all make the count go back
  assert.deepEqual(m(pc, stats({ r: 1200, l: 55 })), { loss: 0 });
});

test('delay is how much slower than its best the line is, only when there was a new answer', () => {
  const m = createMeter(), pc = {};
  m(pc, stats({ r: 0, l: 0, rtt: 0.2, n: 2 })); // 100ms each
  assert.deepEqual(m(pc, stats({ r: 9, l: 0, rtt: 0.28, n: 3 })), { loss: 0, delay: 0 }); // 80ms: the best so far
  assert.deepEqual(m(pc, stats({ r: 19, l: 0, rtt: 0.58, n: 4 })), { loss: 0, delay: 220 });
  assert.deepEqual(m(pc, stats({ r: 29, l: 0, rtt: 0.58, n: 4 })), { loss: 0 });
});

test('nothing at all where something came before is the worst loss; another connection starts over, but knows the best', () => {
  const m = createMeter(), pc = {}, next = {};
  m(pc, stats({ r: 0, l: 0 }));
  assert.equal(m(pc, stats({ r: 0, l: 0 })), null); // nothing yet
  m(pc, stats({ r: 100, l: 0, rtt: 0.05, n: 1 }));
  assert.deepEqual(m(pc, stats({ r: 100, l: 0, rtt: 0.05, n: 1 })), { loss: 100 });
  assert.equal(m(next, stats({ r: 5, l: 0 })), null);
  assert.deepEqual(m(next, stats({ r: 15, l: 0, rtt: 0.25, n: 1 })), { loss: 0, delay: 200 });
});
