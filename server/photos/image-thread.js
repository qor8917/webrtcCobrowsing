// Runs in a thread of its own (imaging.js): decoding and resizing an upload would hold up the calls on the main one.
import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { readImage } from './images.js';

const REFERENCE = 448; // a cat's own picture, as the model is shown it

const { bytes, reference } = workerData;
const image = await readImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
parentPort.postMessage(reference
  ? await sharp(image.large).resize({ width: REFERENCE, height: REFERENCE, fit: 'inside', withoutEnlargement: true }).jpeg().toBuffer()
  : image);
