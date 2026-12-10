import { spawn } from 'node:child_process';

const even = v => Math.round(v / 2) * 2;

export function ffmpegArgs({ width, height, dpr, host, port }) {
  const w = even(Math.round(width * dpr)), h = even(Math.round(height * dpr));
  return [
    '-loglevel', 'warning',
    '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '15', '-video_size', `${w}x${h}`, '-i', ':99.0+0,0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level', '4.0',
    '-pix_fmt', 'yuv420p', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0',
    '-b:v', '1M', '-maxrate', '1M', '-bufsize', '1M', '-an',
    '-payload_type', '96', '-f', 'rtp', `rtp://${host}:${port}?pkt_size=1200`,
  ];
}

export function startStream(opts) {
  let current = opts, proc = null, stopped = false;
  const run = () => {
    proc = spawn('ffmpeg', ffmpegArgs(current), { stdio: ['ignore', 'ignore', 'inherit'] });
    // ffmpeg dying mid-session (e.g. X hiccup) would freeze the share; restart it unless we stopped on purpose
    proc.on('exit', () => { if (!stopped && proc.killedFor !== 'restart') setTimeout(run, 500); });
  };
  run();
  return {
    restart(width, height) {
      current = { ...current, width, height };
      proc.killedFor = 'restart';
      proc.once('exit', run);
      proc.kill('SIGTERM');
    },
    stop() { stopped = true; proc.kill('SIGTERM'); },
  };
}
