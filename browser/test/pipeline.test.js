import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { launchChrome } from '../chrome.js';
import { startCompositor } from '../compositor.js';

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

test('sends H.264 RTP only after start, in the latest size, with a keyframe every second', { timeout: 30000 }, async () => {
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
    assert.ok(frames > 180 && frames < 230, `60fps: ${frames} frames in 3.5s`);

    packets = [];
    comp.resize(668, 390); // the customer turns the phone
    await wait(2000);
    assert.equal(sizes().at(-1), '668x390');
  } finally { comp.stop(); udp.close(); }
});

test('bitrate() changes the cap while running: less data at once, the same 60 frames, and back', { timeout: 30000 }, async () => {
  const udp = dgram.createSocket('udp4').bind(0, '127.0.0.1');
  await once(udp, 'listening');
  let bytes = 0, frames = 0;
  udp.on('message', m => { bytes += m.length; if (m[1] & 128) frames++; });
  const comp = await startCompositor({ width: 500, height: 856 });
  const browser = await launchChrome({ wayland: comp.display });
  try {
    const page = await browser.newPage();
    // reading a long page with pictures, scrolled without a stop
    await page.setContent(`<style>body{margin:0;font:16px sans-serif}i{display:block;height:180px}</style><script>
      for (let n = 0; n < 150; n++) document.write('<p>' + Array.from({ length: 60 }, () => Math.random().toString(36).slice(2, 9)).join(' ') + '</p><i style="background:conic-gradient(hsl(' + n * 40 + ' 80% 50%),hsl(' + n * 70 + ' 80% 70%),#123)"></i>');
      let y = 0; const f = () => { scrollTo(0, y = (y + 6) % 40000); requestAnimationFrame(f); }; f();</script>`);
    comp.start({ host: '127.0.0.1', port: udp.address().port });
    const kbps = async () => {
      await wait(1000); // what was on its way
      bytes = frames = 0;
      await wait(3000);
      assert.ok(frames > 160 && frames < 200, `60fps: ${frames} in 3s`);
      return bytes * 8 / 3000;
    };
    const full = await kbps();
    comp.bitrate(300);
    const low = await kbps();
    comp.bitrate(1500);
    const again = await kbps();
    console.log('kbps', Math.round(full), Math.round(low), Math.round(again));
    assert.ok(full > 1100 && full < 1900, `full ${full}`);
    assert.ok(low < 400, `low ${low}`);
    assert.ok(again > 1100, `again ${again}`);
  } finally { await browser.close(); comp.stop(); udp.close(); }
});
