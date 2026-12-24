import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { audioArgs, streamAudio } from '../audio.js';

test('audioArgs records the null sink and sends Opus RTP to the audio port', () => {
  const a = audioArgs({ host: 'janus', port: 5100 }).join(' ');
  for (const s of ['-fragment_size 3840 -f pulse -i out.monitor', '-af asetpts=N/SR/TB', '-c:a libopus', '-ar 48000', '-ac 2', '-payload_type 111', '-f rtp rtp://janus:5100?pkt_size=1200'])
    assert.ok(a.includes(s), s);
});

test('ffmpeg that dies on its own is restarted', async () => {
  const procs = [];
  const spawnFn = (cmd, args) => { const p = new EventEmitter(); p.args = args; procs.push(p); return p; };
  streamAudio({ host: 'h', port: 5100 }, { spawnFn, respawnMs: 1 });
  procs[0].emit('exit', 1, null);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(procs.length, 2);
  assert.ok(procs[1].args.join(' ').includes('rtp://h:5100'));
});
