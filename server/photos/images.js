// Takes an uploaded file apart: what it is, the day it was taken, and the copies that are shown. The file is not
// trusted: its kind is read from its bytes, and its size in pixels before anything is decoded.
import exifr from 'exifr';
import heicConvert from 'heic-convert';
import heicDecode from 'heic-decode';
import sharp from 'sharp';

const MAX_PIXELS = 50_000_000;
const LARGE = 1600, THUMB = 400;

const ascii = (bytes, from, to) => bytes.toString('latin1', from, to);
// only these four reach a decoder: sharp alone would also take SVG, TIFF, GIF and more
function kindOf(bytes) {
  if (ascii(bytes, 0, 3) === '\xff\xd8\xff') return 'jpg';
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (ascii(bytes, 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(ascii(bytes, 8, 12))) return 'heic';
  return null;
}

const fits = ({ width, height }) => width > 0 && height > 0 && width * height <= MAX_PIXELS;

// 'YYYY-MM-DD' of a day there is
export function isDay(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || v < '1900') return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
}

// Read from the header alone, by sharp for every kind: exifr reads no WebP, and misses the date in some HEIC files
async function header(bytes) {
  const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata();
  return { ...meta, exif: meta.exif?.subarray(ascii(meta.exif, 0, 6) === 'Exif\0\0' ? 6 : 0) };
}

// The camera's own day, as written: the file's date and the date of a later change say nothing about when it was taken
async function dayTaken(exif) {
  if (!exif) return null;
  try {
    const tags = await exifr.parse(exif, { pick: ['DateTimeOriginal'], reviveValues: false });
    const day = String(tags?.DateTimeOriginal ?? '').slice(0, 10).replaceAll(':', '-');
    return isDay(day) ? day : null;
  } catch {
    return null; // a broken tag does not make the picture unreadable
  }
}

// sharp's own build cannot read HEIC (HEVC). The size is asked first: decoding takes 4 bytes a pixel
async function fromHeic(bytes) {
  const images = await heicDecode.all({ buffer: bytes });
  try {
    if (!fits(images[0])) throw new Error('too many pixels');
  } finally {
    images.dispose();
  }
  return Buffer.from(await heicConvert({ buffer: bytes, format: 'JPEG', quality: 0.92 }));
}

// Upright, and with nothing but the picture: sharp writes no metadata unless asked to
const copy = (source, side) => sharp(source, { limitInputPixels: MAX_PIXELS, failOn: 'truncated' })
  .autoOrient()
  .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
  .flatten({ background: '#fff' })
  .jpeg()
  .toBuffer();

export async function readImage(bytes) {
  try {
    const ext = kindOf(bytes);
    if (!ext) throw new Error('unknown kind');
    let source = bytes, exif;
    if (ext === 'heic') {
      source = await fromHeic(bytes);
      exif = (await header(bytes).catch(() => ({}))).exif; // the size was checked on the image that was decoded
    } else {
      const meta = await header(bytes);
      if (!fits(meta)) throw new Error('too many pixels');
      exif = meta.exif;
    }
    const large = await copy(source, LARGE);
    return { ext, takenOn: await dayTaken(exif), large, thumb: await copy(large, THUMB) };
  } catch (e) {
    // a real picture, only too large: from the size check here or sharp's own on the header
    if (/too many pixels|exceeds pixel limit/.test(e.message)) throw new Error('too many pixels');
    // what a decoder says can quote the file: the cause is for telling a lack of memory apart, never for a log
    throw new Error('not an image', { cause: e });
  }
}
