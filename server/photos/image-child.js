// The process that decodes and resizes one upload (imaging.js starts it). A decoder cannot be stopped from outside its
// process, and a crash in native code would take the server and its calls along.
// The file comes on stdin. The answer goes to fd 3: the length of a header (4 bytes), the header as JSON, then the
// bytes it announces.
import { createWriteStream, writeFileSync } from 'node:fs';
import { format } from 'node:util';
import sharp from 'sharp';
import { readImage } from './images.js';

const REFERENCE = 448; // a cat's own picture, as the model is shown it
// what the libraries say when the memory limit is what stopped them
const NO_MEMORY = /memory|allocat|enomem|resource temporarily|pthread|aborted\(/i;
// the HEIC decoder only prints why it failed, and throws the same error for everything: nobody else reads this output
let printed = '';
for (const way of ['log', 'warn', 'error']) console[way] = (...a) => { printed = (printed + format(...a)).slice(-4000); };

try { writeFileSync('/proc/self/oom_score_adj', '800'); } catch { /* should the PC run out, this goes before the calls */ }
sharp.concurrency(1);
sharp.cache(false);

function answer(head, ...blobs) {
  const json = Buffer.from(JSON.stringify(head)), length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  createWriteStream(null, { fd: 3 }).end(Buffer.concat([length, json, ...blobs]));
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
try {
  const image = await readImage(Buffer.concat(chunks));
  if (process.argv[2] === 'reference') {
    const small = await sharp(image.large).resize({ width: REFERENCE, height: REFERENCE, fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer();
    answer({ reference: small.length }, small);
  } else {
    const { ext, takenOn, large, thumb } = image;
    answer({ ext, takenOn, large: large.length, thumb: thumb.length }, large, thumb);
  }
} catch (e) {
  let why = printed;
  for (let at = e; at; at = at.cause) why += ` ${at.code} ${at.message}`;
  answer({ failed: e.message === 'too many pixels' ? e.message : NO_MEMORY.test(why) ? 'too heavy' : 'not an image' });
}
