import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PIPELINE = fileURLToPath(new URL('./gpu/pipeline.py', import.meta.url));

const even = v => Math.round(v / 2) * 2;

// The screen for a customer of w x h CSS px. Chrome's window is never narrower than 500px, so a phone gets a wider
// screen of its own shape and sees it scaled down; zoom makes up for that in the pages (tabs.js), not in Chrome's own
// bars. 4096: the most NVENC's H.264 takes.
export function screenSize(w, h) {
  const s = Math.max(1, 500 / w);
  return { width: even(w * s), height: Math.min(4096, even(h * s)), zoom: s };
}

// One process is both the screen Chrome draws on (a Wayland
// compositor) and its encoder. Resolves when Chrome can connect to `display`; nothing is encoded until start().
// Its death takes Chrome's screen with it, so there is no respawn: exit like a crashed Chrome does (agent.js).
export function startCompositor({ width, height }, { spawnFn = spawn, onExit = () => process.exit(1), timeoutMs = 15000 } = {}) {
  const proc = spawnFn('python3', [PIPELINE, String(even(width)), String(even(height))], { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = m => proc.stdin.write(JSON.stringify(m) + '\n');
  proc.stdin.on('error', () => {}); // written to while it was dying: 'exit' handles that
  return new Promise((resolve, reject) => {
    let ready = false, stopped = false, out = '';
    const fail = () => { stopped = true; clearTimeout(timer); proc.kill('SIGTERM'); reject(new Error('compositor did not start')); };
    const timer = setTimeout(fail, timeoutMs);
    proc.on('error', fail);
    proc.on('exit', () => { if (!stopped) (ready ? onExit : fail)(); });
    proc.stdout.on('data', d => {
      if (ready) return;
      const display = (out += d).match(/^ready (\S+)\n/m)?.[1];
      if (!display) return;
      ready = true;
      clearTimeout(timer);
      resolve({
        display,
        start: ({ host, port }) => send({ dest: [host, port] }),
        resize: (w, h) => send({ size: [even(w), even(h)] }),
        bitrate: kbps => send({ kbps }), // the most the picture may take from now on
        // real input on the screen, as from a mouse, touchscreen and keyboard plugged into it (input.js)
        mouse: (phase, x, y) => send({ mouse: [phase, x, y] }),
        touch: ops => send({ touch: ops }),
        wheel: (x, y, dy) => send({ wheel: [x, y, dy] }),
        keys: list => send({ keys: list }), // [[evdev code, pressed], ...]
        stop() { stopped = true; proc.kill('SIGTERM'); },
      });
    });
  });
}
