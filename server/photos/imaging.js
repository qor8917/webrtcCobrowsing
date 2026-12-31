// An uploaded picture is not trusted and decoding it is slow and large, so each goes to a process of its own that can
// be killed whatever it is doing. It gets a bare environment, pipes for the file and the answer and no other open file
// of ours, a hard limit on memory and CPU time, and a low priority so that calls come first. Under a server run as
// root it runs as nobody, so it cannot read the server's secrets or use its Docker socket; the network it still has.
// What it says back is checked like any stranger's input. All with tools the image has.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDay } from './images.js';

const CPU_SECONDS = 120;
const ENV = { PATH: '/usr/bin:/bin', VIPS_CONCURRENCY: '1', UV_THREADPOOL_SIZE: '2', MALLOC_ARENA_MAX: '2' };
const NOBODY = 65534;
// the longest header and copies an answer may have: a 1600 px JPEG is a few MB at the very most
const MAX_HEAD = 256, MAX_LARGE = 16 * 1024 ** 2, MAX_SMALL = 4 * 1024 ** 2;
const MAX_ANSWER = 4 + MAX_HEAD + MAX_LARGE + MAX_SMALL;
const FAILURES = ['not an image', 'too many pixels', 'too heavy'];
const EXTS = ['jpg', 'png', 'webp', 'heic'];

// The answer in these bytes: { failed } or { image }, or how many bytes it takes to tell. Throws when it is none.
function parse(bytes, reference) {
  if (bytes.length < 4) return 4;
  const length = bytes.readUInt32BE(0);
  if (length > MAX_HEAD) throw new Error('bad answer');
  if (bytes.length < 4 + length) return 4 + length;
  const head = JSON.parse(bytes.toString('utf8', 4, 4 + length));
  if (FAILURES.includes(head?.failed)) return { failed: head.failed };
  const sizes = reference ? [[head?.reference, MAX_SMALL]] : [[head?.large, MAX_LARGE], [head?.thumb, MAX_SMALL]];
  if (!sizes.every(([n, max]) => Number.isInteger(n) && n > 0 && n <= max)) throw new Error('bad answer');
  if (!reference && !(EXTS.includes(head.ext) && (head.takenOn === null || isDay(head.takenOn)))) throw new Error('bad answer');
  const total = sizes.reduce((sum, [n]) => sum + n, 4 + length);
  if (bytes.length < total) return total;
  let at = 4 + length;
  const copies = sizes.map(([n]) => bytes.subarray(at, at += n));
  if (bytes.length > total || !copies.every(c => c.toString('latin1', 0, 3) === '\xff\xd8\xff')) throw new Error('bad answer');
  return { image: reference ? copies[0] : { ext: head.ext, takenOn: head.takenOn, large: copies[0], thumb: copies[1] } };
}

// Reads an answer piece by piece: null until it is all here. Each piece is copied into one block, or a child that sends
// a byte at a time would have us keep millions of them. The block grows with what has come, never past what was announced.
export function answerReader(reference) {
  let block = Buffer.alloc(0), size = 0, need = 4;
  const read = chunk => {
    const end = size + chunk.length;
    if (end > MAX_ANSWER) throw new Error('bad answer');
    if (end > block.length) {
      const bigger = Buffer.allocUnsafe(Math.max(end, Math.min(Math.max(2 * block.length, 4096), need)));
      block.copy(bigger, 0, 0, size);
      block = bigger;
    }
    chunk.copy(block, size);
    size = end;
    while (size >= need) {
      const said = parse(block.subarray(0, size), reference);
      if (typeof said !== 'number') return said;
      need = said;
    }
    return null;
  };
  read.held = () => block.length;
  return read;
}

// Errors: 'not an image' and 'too many pixels' are about the file; 'too heavy' (time, memory, it died or talked
// nonsense) and 'busy' (it did not start) are ours.
// maxData: all the memory the process may write to. A 50 MP HEIC needs about 1.5 GB.
export function createImaging({ script = fileURLToPath(new URL('./image-child.js', import.meta.url)), timeoutMs = 60_000,
  maxData = 3 * 1024 ** 3, maxHeapMb = 768, tools = '/usr/bin/' } = {}) {
  const running = new Set();
  const drop = process.getuid() === 0 ? [`--reuid=${NOBODY}`, `--regid=${NOBODY}`, '--clear-groups', '--no-new-privs'] : [];

  // resolves or rejects only once the process is gone: whoever waits holds the one place for a picture
  function run(bytes, reference) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        // setpriv: the kernel kills it should the server die, also while it is too busy to notice
        child = spawn(`${tools}prlimit`, [`--data=${maxData}`, `--cpu=${CPU_SECONDS}`, '--core=0', '--',
          `${tools}nice`, '-n', '15', `${tools}setpriv`, ...drop, '--pdeathsig', 'KILL', '--',
          process.execPath, `--max-old-space-size=${maxHeapMb}`, script, ...reference ? ['reference'] : []],
        { env: ENV, stdio: ['pipe', 'ignore', 'ignore', 'pipe'] });
      } catch { return reject(new Error('busy')); }
      // the pipe goes too: nothing that still holds it may keep the place taken
      const kill = () => { child.kill('SIGKILL'); child.stdio?.[3]?.destroy(); };
      const timer = setTimeout(kill, timeoutMs);
      let answer;
      const read = answerReader(reference);
      running.add(kill);
      // prlimit, nice and setpriv say 126 or 127 when the next one cannot be run
      const gone = code => {
        clearTimeout(timer);
        running.delete(kill);
        if (answer?.image) resolve(answer.image);
        else reject(new Error(answer?.failed ?? (code === 126 || code === 127 ? 'busy' : 'too heavy')));
      };
      child.on('error', () => (child.pid ? kill() : gone(127)));
      child.once('close', gone); // the process has ended and all it wrote has been read
      child.stdin?.on('error', () => {}); // it died before taking the whole file: 'close' tells
      child.stdin?.end(bytes);
      child.stdio?.[3]?.on('error', () => {}).on('data', chunk => {
        if (answer) return;
        try { answer = read(chunk); } catch { return kill(); }
        if (answer) kill(); // nothing left to wait for, and the native libraries need no tidy end
      });
    });
  }

  return {
    // as readImage
    photo: bytes => run(bytes, false),
    reference: bytes => run(bytes, true),
    // at shutdown
    close: () => running.forEach(kill => kill()),
  };
}
