import { spawn } from 'node:child_process';

const even = v => Math.round(v / 2) * 2;

export function ffmpegArgs({ width, height, dpr, host, port }) {
  const w = even(Math.round(width * dpr)), h = even(Math.round(height * dpr));
  return [
    '-loglevel', 'warning',
    '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '15', '-video_size', `${w}x${h}`, '-i', ':99.0+0,0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level', '4.0',
    '-pix_fmt', 'yuv420p', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0',
    // 900k leaves room for RTP/UDP headers under the 1Mbps budget
    '-b:v', '900k', '-maxrate', '900k', '-bufsize', '900k', '-an',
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
