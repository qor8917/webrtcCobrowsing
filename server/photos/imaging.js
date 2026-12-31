// An uploaded picture is not trusted and decoding it is slow, so each goes to a new thread that is stopped when it
// takes too long or too much memory. A decoder that dies takes that upload with it and nothing else.
import { Worker } from 'node:worker_threads';
import 'sharp'; // loaded on the main thread first: on Linux its libraries must outlive the threads that use them

const buffer = b => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

export function createImaging({ script = new URL('./image-thread.js', import.meta.url), timeoutMs = 60_000,
  maxHeapMb = 768, maxGrowth = 2 * 1024 ** 3 } = {}) { // a 50 MP HEIC takes 1.4 GB
  function run(bytes, reference) {
    return new Promise((resolve, reject) => {
      const thread = new Worker(script, { workerData: { bytes, reference }, resourceLimits: { maxOldGenerationSizeMb: maxHeapMb } });
      // the heap limit does not count pixel buffers and the decoder's own memory: the whole process is watched for those
      const before = process.memoryUsage.rss();
      const watch = setInterval(() => { if (process.memoryUsage.rss() - before > maxGrowth) end(); }, 50);
      const timer = setTimeout(end, timeoutMs);
      function end(result) {
        clearInterval(watch);
        clearTimeout(timer);
        thread.terminate();
        if (result) resolve(result);
        else reject(new Error('not an image'));
      }
      thread.once('message', end);
      thread.once('error', () => end());
      thread.once('exit', () => end());
    });
  }
  return {
    // as readImage
    async photo(bytes) {
      const image = await run(bytes, false);
      return { ...image, large: buffer(image.large), thumb: buffer(image.thumb) };
    },
    reference: async bytes => buffer(await run(bytes, true)),
  };
}
