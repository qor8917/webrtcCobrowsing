// The real pipeline: runs only in the cobrowse-browser-gpu image on an NVIDIA host
//   docker run --rm --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all --device /dev/dri/renderD<nvidia> cobrowse-browser-gpu npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import { once } from 'node:events';
import { startCompositor } from '../compositor.js';

const skip = !(fs.existsSync('/dev/nvidia0') && fs.existsSync('/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstwaylanddisplaysrc.so')) && 'needs the GPU image';
const wait = ms => new Promise(r => setTimeout(r, ms));

// width x height out of a baseline SPS (no emulation bytes or cropping other than the bottom/right edge handled)
function spsSize(nal) {
  let pos = 32; // NAL header, profile, constraints, level
  const bytes = Buffer.from(nal.toString('hex').replace(/^((?:..)*?)000003/, '$10000'), 'hex');
  const bit = () => (bytes[pos >> 3] >> (7 - (pos++ & 7))) & 1;
  const bits = n => { let v = 0; while (n--) v = v * 2 + bit(); return v; };
  const ue = () => { let z = 0; while (!bit()) z++; return 2 ** z - 1 + bits(z); };
  ue(); ue(); // sps id, log2_max_frame_num
  const poc = ue();
  if (poc === 0) ue();
  assert.notEqual(poc, 1);
  ue(); bit(); // ref frames, gaps
  let w = (ue() + 1) * 16, h = (ue() + 1) * 16;
  assert.equal(bit(), 1, 'progressive');
  bit(); // direct_8x8
  if (bit()) { const [l, r, t, b] = [ue(), ue(), ue(), ue()]; w -= 2 * (l + r); h -= 2 * (t + b); }
  return `${w}x${h}`;
}
function nals(rtp) {
  const p = rtp.subarray(12), type = p[0] & 31;
  if (type !== 24) return [p]; // a single NAL or a fragment
  const out = [];
  for (let i = 1; i < p.length;) { const n = p.readUInt16BE(i); out.push(p.subarray(i + 2, i + 2 + n)); i += 2 + n; }
  return out;
}

test('sends H.264 RTP only after start, in the latest size, with a keyframe every second', { skip, timeout: 30000 }, async () => {
  const udp = dgram.createSocket('udp4').bind(0, '127.0.0.1');
  await once(udp, 'listening');
  let packets = [];
  udp.on('message', m => packets.push(m));
  const sizes = () => packets.flatMap(nals).filter(n => (n[0] & 31) === 7).map(spsSize);

  const comp = await startCompositor({ width: 1280, height: 720 });
  try {
    await wait(1000);
    assert.equal(packets.length, 0, 'nothing is encoded before start');
    // what a claim does: the customer's size, then the destination, back to back
    comp.resize(390, 668);
    comp.start({ host: '127.0.0.1', port: udp.address().port });
    await wait(3500);
    const first = sizes();
    assert.ok(first.length >= 3 && first.length <= 5, `a keyframe a second: ${first}`);
    assert.ok(first.slice(1).every(s => s === '390x668'), `${first}`);
    assert.ok(packets.every(m => (m[1] & 127) === 96 && m.length <= 1200), 'payload type 96, at most 1200 bytes');
    const frames = packets.filter(m => m[1] & 128).length;
    assert.ok(frames > 60 && frames < 100, `24fps: ${frames} frames in 3.5s`);

    packets = [];
    comp.resize(668, 390); // the customer turns the phone
    await wait(2000);
    assert.equal(sizes().at(-1), '668x390');
  } finally { comp.stop(); udp.close(); }
});
