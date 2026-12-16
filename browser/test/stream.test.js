import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ffmpegArgs, audioArgs } from '../stream.js';

test('ffmpegArgs pins capture and encoding', () => {
  const a = ffmpegArgs({ width: 390, height: 668, dpr: 2, host: 'janus', port: 5000 }).join(' ');
  for (const s of ['-f x11grab', '-framerate 24', '-video_size 780x1336', '-i :99.0+0,0', '-c:v libx264', '-threads 2',
    '-preset superfast', '-tune zerolatency', '-profile:v baseline', '-level 4.0', '-pix_fmt yuv420p',
    '-g 24', '-keyint_min 24', '-crf 28', '-maxrate 1500k', '-bufsize 500k', '-an', '-payload_type 96', '-f rtp rtp://janus:5000?pkt_size=1200'])
    assert.ok(a.includes(s), s);
  assert.ok(!a.includes('-b:v'), 'no bitrate target: CRF spends only what the picture needs');
});
test('audioArgs records the null sink and sends Opus RTP to the audio port', () => {
  const a = audioArgs({ host: 'janus', port: 5100 }).join(' ');
  for (const s of ['-fragment_size 3840 -f pulse -i out.monitor', '-af asetpts=N/SR/TB', '-c:a libopus', '-ar 48000', '-ac 2', '-payload_type 111', '-f rtp rtp://janus:5100?pkt_size=1200'])
    assert.ok(a.includes(s), s);
});
test('odd capture sizes rounded to even', () => {
  assert.ok(ffmpegArgs({ width: 391, height: 667, dpr: 1, host: 'h', port: 1 }).join(' ').includes('-video_size 392x668'));
  assert.ok(ffmpegArgs({ width: 393, height: 659, dpr: 1.75, host: 'h', port: 1 }).join(' ').includes('-video_size 688x1154'));
});

import { EventEmitter } from 'node:events';
import { startStream } from '../stream.js';

function fakeSpawn() {
  const procs = [];
  const fn = (cmd, args) => {
    const p = new EventEmitter();
    p.args = args;
    p.kill = () => setImmediate(() => p.emit('exit', null, 'SIGTERM'));
    procs.push(p);
    return p;
  };
  return { fn, procs };
}
const tick = () => new Promise(r => setTimeout(r, 20));

test('restart replaces ffmpeg with the new size', async () => {
  const sp = fakeSpawn();
  const s = startStream({ width: 390, height: 668, dpr: 1, host: 'h', port: 1 }, { spawnFn: sp.fn });
  s.restart(668, 390);
  await tick();
  assert.equal(sp.procs.length, 2);
  assert.ok(sp.procs[1].args.join(' ').includes('-video_size 668x390'));
  s.stop();
});

test('two quick restarts start only one new ffmpeg, with the latest size', async () => {
  const sp = fakeSpawn();
  const s = startStream({ width: 390, height: 668, dpr: 1, host: 'h', port: 1 }, { spawnFn: sp.fn });
  s.restart(668, 390);
  s.restart(390, 668);
  await tick();
  assert.equal(sp.procs.length, 2);
  assert.ok(sp.procs[1].args.join(' ').includes('-video_size 390x668'));
  s.stop();
});

test('ffmpeg that dies on its own is restarted; stop() is final', async () => {
  const sp = fakeSpawn();
  const s = startStream({ width: 390, height: 668, dpr: 1, host: 'h', port: 1 }, { spawnFn: sp.fn, respawnMs: 1 });
  sp.procs[0].emit('exit', 1, null);
  await tick();
  assert.equal(sp.procs.length, 2);
  s.stop();
  await tick();
  assert.equal(sp.procs.length, 2);
});

test('startStream runs the args builder it is given (audio)', () => {
  const sp = fakeSpawn();
  const s = startStream({ host: 'h', port: 5100 }, { spawnFn: sp.fn, args: audioArgs });
  assert.ok(sp.procs[0].args.join(' ').includes('rtp://h:5100'));
  s.stop();
});
