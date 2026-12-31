// The process that decodes and resizes one upload (imaging.js starts it). A decoder cannot be stopped from outside its
// process, and a crash in native code would take the server and its calls along.
import { writeFileSync } from 'node:fs';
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

process.on('disconnect', () => process.exit());
process.on('message', async ({ bytes, reference }) => {
  try {
    const image = await readImage(bytes);
    process.send({ image: reference
      ? await sharp(image.large).resize({ width: REFERENCE, height: REFERENCE, fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer()
      : image });
  } catch (e) {
    let why = printed;
    for (let at = e; at; at = at.cause) why += ` ${at.code} ${at.message}`;
    process.send({ failed: NO_MEMORY.test(why) ? 'too heavy' : 'not an image' });
  }
});
process.send({ ready: true }); // a job sent before the listener is there could be lost
