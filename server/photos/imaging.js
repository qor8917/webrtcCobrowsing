// An uploaded picture is not trusted and decoding it is slow and large, so each goes to a process of its own that can
// be killed whatever it is doing. It is given nothing of ours: no secrets, no open files but the channel to here, a
// hard limit on memory and CPU time, and a low priority so that calls come first. All with tools the image has.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CPU_SECONDS = 120;
const ENV = { PATH: '/usr/bin:/bin', VIPS_CONCURRENCY: '1', UV_THREADPOOL_SIZE: '2', MALLOC_ARENA_MAX: '2' };

const buffer = b => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

// Errors: 'not an image' is about the file; 'too heavy' (time, memory, or it died) and 'busy' (it did not start) are ours.
// maxData: all the memory the process may write to. A 50 MP HEIC needs about 1.5 GB.
export function createImaging({ script = fileURLToPath(new URL('./image-child.js', import.meta.url)), timeoutMs = 60_000,
  maxData = 3 * 1024 ** 3, maxHeapMb = 768, tools = '/usr/bin/' } = {}) {
  const running = new Set();

  // resolves or rejects only once the process is gone: whoever waits holds the one place for a picture
  function run(bytes, reference) {
    return new Promise((resolve, reject) => {
      let child, answer;
      try {
        // setpriv: the kernel kills it should the server die, also while it is too busy to notice
        child = spawn(`${tools}prlimit`, [`--data=${maxData}`, `--cpu=${CPU_SECONDS}`, '--core=0', '--',
          `${tools}nice`, '-n', '15', `${tools}setpriv`, '--pdeathsig', 'KILL', '--',
          process.execPath, `--max-old-space-size=${maxHeapMb}`, script],
        { env: ENV, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
      } catch { return reject(new Error('busy')); }
      const kill = () => child.kill('SIGKILL');
      const timer = setTimeout(kill, timeoutMs);
      const gone = error => {
        clearTimeout(timer);
        running.delete(child);
        if (error) reject(new Error(error));
        else resolve(answer);
      };
      running.add(child);
      child.on('error', () => (child.pid ? kill() : gone('busy')));
      child.on('message', m => {
        if (m.ready) return void child.send({ bytes, reference }, e => { if (e) kill(); });
        answer = m;
        kill(); // nothing left to wait for, and the native libraries need no tidy end
      });
      child.once('exit', () => gone(answer?.image ? null : answer?.failed ?? 'too heavy'));
    }).then(m => m.image);
  }

  return {
    // as readImage
    async photo(bytes) {
      const image = await run(bytes, false);
      return { ...image, large: buffer(image.large), thumb: buffer(image.thumb) };
    },
    reference: async bytes => buffer(await run(bytes, true)),
    // at shutdown
    close: () => running.forEach(child => child.kill('SIGKILL')),
  };
}
