import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRtp, splitNals } from '../rtp.js';

const parse = p => ({ v: p[0] >> 6, marker: p[1] >> 7, pt: p[1] & 0x7f, seq: p.readUInt16BE(2), ts: p.readUInt32BE(4), ssrc: p.readUInt32BE(8), payload: p.subarray(12) });
const annexB = (...nals) => Buffer.concat(nals.flatMap(n => [Buffer.from([0, 0, 0, 1]), n]));
const nal = (type, size) => { const b = Buffer.alloc(size, 7); b[0] = 0x60 | type; return b; };

function capture(opts) {
  const out = [];
  return { out, rtp: createRtp({ pt: 96, clock: 90000, ssrc: 0x1234, send: b => out.push(parse(b)), ...opts }) };
}

test('splitNals handles 3- and 4-byte start codes', () => {
  const b = Buffer.from([0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 0, 0, 0, 1, 0x65, 3]);
  assert.deepEqual(splitNals(b).map(n => [...n]), [[0x67, 1], [0x68, 2], [0x65, 3]]);
});

test('a small NAL is one packet with the marker; header fields are right', () => {
  const { out, rtp } = capture();
  rtp.h264({ pts: 0, config: false, key: false, data: annexB(nal(1, 100)) });
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].v, out[0].marker, out[0].pt, out[0].ssrc, out[0].payload.length], [2, 1, 96, 0x1234, 100]);
});

test('a 3000-byte NAL becomes 3 FU-A packets of at most 1200 bytes', () => {
  const sent = [];
  const rtp = createRtp({ pt: 96, clock: 90000, send: b => sent.push(b) });
  const big = nal(5, 3000);
  rtp.h264({ pts: 0, config: false, key: false, data: annexB(big) });
  assert.equal(sent.length, 3);
  assert.ok(sent.every(b => b.length <= 1200));
  const [a, b, c] = sent.map(parse);
  assert.deepEqual([a.payload[0] & 0x1f, a.payload[1] >> 6, b.payload[1] >> 6, c.payload[1] >> 6], [28, 0b10, 0b00, 0b01]);
  assert.equal(a.payload[1] & 0x1f, 5);
  assert.deepEqual([a.marker, b.marker, c.marker], [0, 0, 1]);
  assert.deepEqual([b.seq - a.seq, c.seq - b.seq], [1, 1]);
  // the NAL is rebuilt from the header + fragments
  const rebuilt = Buffer.concat([Buffer.from([(a.payload[0] & 0xe0) | 5]), ...[a, b, c].map(p => p.payload.subarray(2))]);
  assert.deepEqual(rebuilt, big);
});

test('SPS/PPS go out again before every keyframe, with the frame timestamp', () => {
  const { out, rtp } = capture();
  rtp.h264({ pts: 0, config: true, key: false, data: annexB(nal(7, 10), nal(8, 4)) });
  assert.equal(out.length, 0);
  rtp.h264({ pts: 1_000_000, config: false, key: true, data: annexB(nal(5, 50)) });
  rtp.h264({ pts: 1_100_000, config: false, key: false, data: annexB(nal(1, 50)) });
  rtp.h264({ pts: 2_000_000, config: false, key: true, data: annexB(nal(5, 50)) });
  assert.deepEqual(out.map(p => p.payload[0] & 0x1f), [7, 8, 5, 1, 7, 8, 5]);
  assert.deepEqual(out.map(p => p.marker), [0, 0, 1, 1, 0, 0, 1]);
  assert.equal(out[0].ts, out[2].ts);
  assert.equal((out[4].ts - out[2].ts) >>> 0, 90000);
});

test('opus: config dropped, one packet each, 48k clock', () => {
  const out = [];
  const rtp = createRtp({ pt: 111, clock: 48000, send: b => out.push(parse(b)) });
  rtp.opus({ pts: 0, config: true, data: Buffer.from('OpusHead') });
  rtp.opus({ pts: 0, config: false, data: Buffer.from([1, 2, 3]) });
  rtp.opus({ pts: 20_000, config: false, data: Buffer.from([4]) });
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].pt, (out[1].ts - out[0].ts) >>> 0, [...out[1].payload]], [111, 960, [4]]);
});
