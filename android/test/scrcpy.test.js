import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReader, msg, ACTION } from '../scrcpy.js';

const frame = (ptsFlags, data) => {
  const h = Buffer.alloc(12);
  h.writeBigUInt64BE(ptsFlags, 0);
  h.writeUInt32BE(data.length, 8);
  return Buffer.concat([h, data]);
};

test('reader reassembles a stream that arrives one byte at a time', () => {
  const header = Buffer.from([0x68, 0x32, 0x36, 0x34, 0, 0, 2, 0x48, 0, 0, 4, 0xf0]); // h264 584x1264
  const stream = Buffer.concat([header,
    frame(1n << 63n, Buffer.from([0, 0, 0, 1, 0x67])),
    frame((1n << 62n) | 1000n, Buffer.from([0, 0, 0, 1, 0x65, 9])),
    frame(2000n, Buffer.from([0, 0, 0, 1, 0x41]))]);
  const headers = [], packets = [];
  const read = createReader({ headerBytes: 12, onHeader: h => headers.push(Buffer.from(h)), onPacket: p => packets.push({ ...p, data: [...p.data] }) });
  for (const b of stream) read(Buffer.from([b]));
  assert.deepEqual(headers, [header]);
  assert.deepEqual(packets, [
    { pts: 0, config: true, key: false, data: [0, 0, 0, 1, 0x67] },
    { pts: 1000, config: false, key: true, data: [0, 0, 0, 1, 0x65, 9] },
    { pts: 2000, config: false, key: false, data: [0, 0, 0, 1, 0x41] },
  ]);
});

test('reader handles several frames in one chunk and an audio-sized header', () => {
  const packets = [];
  const read = createReader({ headerBytes: 4, onHeader: () => {}, onPacket: p => packets.push(p.pts) });
  read(Buffer.concat([Buffer.from('opus'), frame(10n, Buffer.from([1])), frame(20n, Buffer.from([2]))]));
  assert.deepEqual(packets, [10, 20]);
});

test('touch message: 32 bytes, big-endian, pressure as u16 fixed point', () => {
  const b = msg.touch({ action: ACTION.DOWN, pointerId: 3, x: 10, y: 20, w: 584, h: 1264, pressure: 1 });
  assert.deepEqual([...b], [2, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 10, 0, 0, 0, 20, 0x02, 0x48, 0x04, 0xf0, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...msg.touch({ action: ACTION.UP, pointerId: 13, x: 0, y: 0, w: 8, h: 8, pressure: 0 })].slice(0, 10), [2, 1, 0, 0, 0, 0, 0, 0, 0, 13]);
});

test('key, text, scroll and reset messages', () => {
  assert.deepEqual([...msg.key({ action: ACTION.UP, keycode: 66, metastate: 0x3000 })], [0, 1, 0, 0, 0, 66, 0, 0, 0, 0, 0, 0, 0x30, 0]);
  assert.deepEqual([...msg.text('a')], [1, 0, 0, 0, 1, 0x61]);
  assert.deepEqual([...msg.text('é')], [1, 0, 0, 0, 2, 0xc3, 0xa9]);
  const s = msg.scroll({ x: 1, y: 2, w: 8, h: 16, hscroll: 0, vscroll: 1 });
  assert.equal(s.length, 21);
  assert.deepEqual([...s.subarray(13, 17)], [0, 0, 0x7f, 0xff]);
  assert.deepEqual([...msg.scroll({ x: 0, y: 0, w: 8, h: 8, hscroll: 0, vscroll: -0.5 }).subarray(15, 17)], [0xc0, 0x00]);
  assert.deepEqual([...msg.resetVideo()], [17]);
});

test('setClipboard: utf-8 text, paste flag, no ack (sequence 0)', () => {
  assert.deepEqual([...msg.setClipboard('안', true)], [9, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 3, 0xec, 0x95, 0x88]);
  assert.equal(msg.setClipboard('a', false)[9], 0);
});
