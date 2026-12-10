import { spawn } from 'node:child_process';

const even = v => Math.round(v / 2) * 2;

export function ffmpegArgs({ width, height, dpr, host, port }) {
  const w = even(Math.round(width * dpr)), h = even(Math.round(height * dpr));
  return [
    '-loglevel', 'warning',
    '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '15', '-video_size', `${w}x${h}`, '-i', ':99.0+0,0',
    '-c:v', 'libx264', '-preset', 'superfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level', '4.0',
    // superfast + 2s keyframes: measured SSIM 0.993 vs 0.938 (ultrafast, 1s) on scrolling text at 900k;
    // keyframes are the costliest frames, but a new viewer may wait up to 2s for the first picture
    '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
    // CRF: spend only what the picture needs (a still page measured ~300k vs ~690k with a 900k target, same SSIM);
    // maxrate keeps motion under the 1Mbps budget with room for RTP/UDP headers
    '-crf', '28', '-maxrate', '900k', '-bufsize', '900k', '-an',
    '-payload_type', '96', '-f', 'rtp', `rtp://${host}:${port}?pkt_size=1200`,
  ];
}

export function startStream(opts, { spawnFn = spawn, respawnMs = 500 } = {}) {
  let current = opts, proc = null, stopped = false, restarting = false;
  const run = () => {
    const p = spawnFn('ffmpeg', ffmpegArgs(current), { stdio: ['ignore', 'ignore', 'inherit'] });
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
