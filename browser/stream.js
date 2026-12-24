import { spawn } from 'node:child_process';

export const even = v => Math.round(v / 2) * 2;

export function ffmpegArgs({ width, height, dpr, host, port }) {
  const w = even(Math.round(width * dpr)), h = even(Math.round(height * dpr));
  return [
    '-loglevel', 'warning',
    '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '24', '-video_size', `${w}x${h}`, '-i', ':99.0+0,0',
    // the container sees all host cores (16) and x264 would spawn threads for each: measured 35% → 12% of a core at 2
    '-c:v', 'libx264', '-threads', '2', '-preset', 'superfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level', '4.0',
    // superfast deblocks (ultrafast doesn't). A keyframe every 24 frames = 1s: a viewer whose packet loss
    // NACK couldn't repair stays frozen until the next one (Janus can't pass their keyframe request to ffmpeg)
    '-pix_fmt', 'yuv420p', '-g', '24', '-keyint_min', '24', '-sc_threshold', '0',
    // CRF: spend only what the picture needs (a still page measured ~300k vs ~690k with a 900k target, same SSIM);
    // maxrate caps motion (scrolling) at 1.5Mbps so a weak customer link (it also carries the 1Mbps call) doesn't queue;
    // no congestion control on this path, every viewer gets the same rate. bufsize = the burst allowed on top:
    // ffmpeg sends each frame at once, so a burst waits in the network for bufsize/link-rate (500k ≈ 0.17s at 3Mbps)
    '-crf', '28', '-maxrate', '1500k', '-bufsize', '500k', '-an',
    '-payload_type', '96', '-f', 'rtp', `rtp://${host}:${port}?pkt_size=1200`,
  ];
}

// The shared Chrome's sound (chrome.js startAudio), Opus as WebRTC wants it; its own process so a resize never cuts it.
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

export function startStream(opts, { spawnFn = spawn, respawnMs = 500, args = ffmpegArgs } = {}) {
  let current = opts, proc = null, stopped = false, restarting = false;
  const run = () => {
    const p = spawnFn('ffmpeg', args(current), { stdio: ['ignore', 'ignore', 'inherit'] });
    proc = p;
    p.on('exit', () => {
      if (stopped) return;
      if (restarting) { restarting = false; run(); return; } // the size changed: start again with the latest size
      setTimeout(() => { if (!stopped && proc === p) run(); }, respawnMs); // died on its own (e.g. X hiccup)
    });
  };
  run();
  return {
    restart(width, height) {
      current = { ...current, width, height };
      if (restarting) return; // a kill is already in flight; the new process will pick up `current`
      restarting = true;
      proc.kill('SIGTERM');
    },
    stop() { stopped = true; proc.kill('SIGTERM'); },
  };
}
