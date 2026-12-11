import { spawn } from 'node:child_process';

const even = v => Math.round(v / 2) * 2;

export function ffmpegArgs({ width, height, dpr, host, port }) {
  const w = even(Math.round(width * dpr)), h = even(Math.round(height * dpr));
  return [
    '-loglevel', 'warning',
    '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '15', '-video_size', `${w}x${h}`, '-i', ':99.0+0,0',
    // the container sees all host cores (16) and x264 would spawn threads for each: measured 35% → 12% of a core at 2
    '-c:v', 'libx264', '-threads', '2', '-preset', 'superfast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level', '4.0',
    // superfast deblocks (ultrafast doesn't); 2s keyframes leave more bits for motion,
    // but a new viewer may wait up to 2s for the first picture
    '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
    // CRF: spend only what the picture needs (a still page measured ~300k vs ~690k with a 900k target, same SSIM);
    // maxrate caps motion (scrolling) at 3Mbps; no congestion control on this path, every viewer gets the same rate
    '-crf', '28', '-maxrate', '3000k', '-bufsize', '3000k', '-an',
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
