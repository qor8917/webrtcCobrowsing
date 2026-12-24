import { spawn } from 'node:child_process';

// The shared Chrome's sound (chrome.js startAudio), Opus as WebRTC wants it.
export function audioArgs({ host, port }) {
  return [
    '-loglevel', 'warning',
    // 3840 bytes = 20ms of 48kHz stereo s16: pulse hands over one Opus packet's worth at a time, so packets leave
    // every 20ms (the default ~50ms chunks went out in bursts and the receivers' jitter buffers stretched the sound)
    '-fragment_size', '3840', '-f', 'pulse', '-i', 'out.monitor',
    // timestamps from the sample count, not the wall clock: RTP steps exactly 960 (wall-clock jitter made 956-961 and clicks)
    '-af', 'asetpts=N/SR/TB',
    '-ac', '2', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-application', 'audio', '-frame_duration', '20',
    '-payload_type', '111', '-f', 'rtp', `rtp://${host}:${port}?pkt_size=1200`,
  ];
}

// Runs as long as the container; an ffmpeg that dies on its own is started again.
export function streamAudio(opts, { spawnFn = spawn, respawnMs = 500 } = {}) {
  const p = spawnFn('ffmpeg', audioArgs(opts), { stdio: ['ignore', 'ignore', 'inherit'] });
  p.on('exit', () => setTimeout(() => streamAudio(opts, { spawnFn, respawnMs }), respawnMs));
}
