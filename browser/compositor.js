import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { even } from './stream.js';

const PIPELINE = fileURLToPath(new URL('./gpu/pipeline.py', import.meta.url));

// The GPU counterpart of startDisplay + startStream: one process is both the screen Chrome draws on (a Wayland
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
        stop() { stopped = true; proc.kill('SIGTERM'); },
      });
    });
  });
}
