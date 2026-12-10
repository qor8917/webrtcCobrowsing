import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ffmpegArgs } from '../stream.js';

test('ffmpegArgs pins capture and encoding', () => {
  const a = ffmpegArgs({ width: 390, height: 668, dpr: 2, host: 'janus', port: 5000 }).join(' ');
  for (const s of ['-f x11grab', '-framerate 15', '-video_size 780x1336', '-i :99.0+0,0', '-c:v libx264',
    '-preset ultrafast', '-tune zerolatency', '-profile:v baseline', '-level 4.0', '-pix_fmt yuv420p',
    '-g 15', '-keyint_min 15', '-b:v 1M', '-maxrate 1M', '-an', '-payload_type 96', '-f rtp rtp://janus:5000?pkt_size=1200'])
    assert.ok(a.includes(s), s);
});
test('odd capture sizes rounded to even', () => {
  assert.ok(ffmpegArgs({ width: 391, height: 667, dpr: 1, host: 'h', port: 1 }).join(' ').includes('-video_size 392x668'));
  assert.ok(ffmpegArgs({ width: 393, height: 659, dpr: 1.75, host: 'h', port: 1 }).join(' ').includes('-video_size 688x1154'));
});
