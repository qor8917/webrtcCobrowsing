// The owner's requests to manage the cat photos, and sending a picture. The server is open to the internet: who asks
// is settled before anything is read, and every answer forbids keeping it. Logs carry codes only.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isObject, lines, UNWANTED } from './ai.js';
import { isDay } from './images.js';
import { ACTIONS, POSTURES } from './vocab.js';

const MB = 1024 * 1024;
const MAX_UPLOAD = 30 * MB, MAX_CATS_BODY = 20 * MB, MAX_EDIT_BODY = 64 * 1024, MAX_REFERENCE = 10 * MB;
const MIN_FREE = 5 * 1024 * MB;
const IDLE_MS = 30_000;
const CATS = 10, NAME = 20, NICKNAMES = 5, TEXT = 200; // as ai.js keeps them
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' };

export const isPhotoPath = path => path === '/photos.html' || path.startsWith('/photos/');

// The browser says where a request comes from, and no page can write these headers itself. SameSite alone would let
// another port or subdomain of ours act as the owner.
function ourPage({ headers }) {
  const site = headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  try {
    const origin = new URL(headers.origin);
    return origin.protocol === 'https:' && origin.host === headers.host;
  } catch { return false; }
}

// what nobody will read is thrown away, and not for ever
function discard(req) {
  let size = 0;
  req.on('data', c => { if ((size += c.length) > MAX_UPLOAD) req.destroy(); });
  req.on('error', () => {});
  req.resume();
}

// The body, counted as it comes (a said length is not believed). 'big', or null when it stopped before its end
function receive(req, max) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    const data = c => {
      if ((size += c.length) > max) return end('big');
      chunks.push(c);
      timer.refresh();
    };
    const end = value => {
      clearTimeout(timer);
      req.off('data', data);
      resolve(value);
    };
    const timer = setTimeout(() => { req.destroy(); end(null); }, IDLE_MS);
    req.on('data', data);
    req.once('end', () => end(Buffer.concat(chunks)));
    req.once('error', () => end(null));
    req.once('close', () => end(null));
  });
}

const only = (v, keys) => isObject(v) && Object.keys(v).every(k => keys.includes(k));
const json = bytes => { try { return JSON.parse(bytes.toString('utf8')); } catch { return undefined; } };
const fold = s => s.toLowerCase();

// a name goes into the model's prompt and into memos: one short line
function nameOf(v) {
  if (typeof v !== 'string' || /\p{C}/u.test(v)) return null;
  const name = v.normalize().trim();
  return name && name.length <= NAME && name !== '모름' ? name : null;
}
// free text with its line breaks made alike, or null
function freeText(v) {
  if (typeof v !== 'string') return null;
  const t = lines(v);
  return t.length <= TEXT && t.search(UNWANTED) < 0 ? t : null;
}

// the picture as sent, if it is a JPEG, PNG or WebP
function fromBase64(v) {
  if (typeof v !== 'string' || !v || v.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
  return Buffer.from(v, 'base64');
}
const isPicture = b => ['\xff\xd8\xff', '\x89PNG\r\n\x1a\n'].some(m => b.toString('latin1', 0, m.length) === m)
  || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');

// The list as sent, checked whole before a picture of it is opened: null when anything is off. Ids are the store's
// own to check against what it has.
function catsOf(body) {
  if (!only(body, ['cats', 'known']) || !Array.isArray(body.cats) || body.cats.length > CATS) return null;
  if (body.known !== undefined && !(Array.isArray(body.known) && body.known.every(id => Number.isSafeInteger(id) && id > 0))) return null;
  const taken = new Set(), cats = [];
  for (const c of body.cats) {
    if (!only(c, ['id', 'name', 'nicknames', 'looks', 'photo'])) return null;
    if (c.id !== undefined && !(Number.isSafeInteger(c.id) && c.id > 0)) return null;
    const looks = freeText(c.looks);
    if (!Array.isArray(c.nicknames) || c.nicknames.length > NICKNAMES || looks === null) return null;
    const name = nameOf(c.name), nicknames = c.nicknames.map(nameOf);
    if (!name || nicknames.includes(null)) return null;
    // one word must mean one cat
    const own = new Set([name, ...nicknames].map(fold));
    if ([...own].some(n => taken.has(n))) return null;
    own.forEach(n => taken.add(n));
    let photo = c.photo;
    if (typeof photo === 'string') {
      photo = fromBase64(photo);
      if (!photo || photo.length > MAX_REFERENCE) return null;
    } else if (photo !== undefined && photo !== null) return null;
    cats.push({ ...c.id !== undefined && { id: c.id }, name, nicknames, looks: looks.trim(), ...photo !== undefined && { photo } });
  }
  return cats;
}

// A memo written by hand: the words the search knows, and cats that are registered or already in this photo's memo
// (one removed since it was written is still in there)
function memoOf(memo, names) {
  if (!only(memo, ['cats', 'place', 'note']) || !Array.isArray(memo.cats) || memo.cats.length > CATS) return null;
  const cats = memo.cats.map(c => {
    if (!only(c, ['name', 'action', 'posture', 'face', 'note']) || !names.includes(c.name)) return null;
    if (!ACTIONS.includes(c.action) || !POSTURES.includes(c.posture)) return null;
    const face = freeText(c.face), note = freeText(c.note);
    return face === null || note === null ? null : { name: c.name, action: c.action, posture: c.posture, face, note };
  });
  const place = freeText(memo.place), note = freeText(memo.note);
  return place === null || note === null || cats.includes(null) ? null : { cats, place, note };
}

const catList = store => store.cats().map(({ photo, ...cat }) => ({ ...cat, hasPhoto: Boolean(photo) }));

// store null: it could not be opened. isOwner null: the feature is off. known(cookie header): signed in with a name of
// their own, only to tell 401 from 403. mayView(room, cookie header, id): who is in a call may see what it shows.
// True when the request was one of these.
export function createPhotoHttp({ store, worker, imaging, isOwner, known = () => false, mayView = () => false, freeBytes, page }) {
  // one upload or cat list at a time: each may hold a large file and its decoded pixels
  let heavy = false;

  return async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return false; }
    const path = url.pathname;
    if (!isPhotoPath(path)) return false;

    const reads = req.method === 'GET';
    const send = (status, type, body, headers) => {
      if (res.destroyed) return true;
      res.writeHead(status, { ...HEADERS, ...type && { 'content-type': type }, ...headers });
      res.end(body);
      if (!req.complete) discard(req);
      return true;
    };
    const out = (status, body = {}, headers) => send(status, 'application/json', JSON.stringify(body), headers);
    // whoever is refused is not listened to any further
    const refuse = status => out(status, {}, reads ? {} : { connection: 'close' });
    // the folder or the list: someone who opened the page is told in words
    const unavailable = () => (reads && path === '/photos.html'
      ? send(503, 'text/plain; charset=utf-8', '사진 저장 폴더를 읽을 수 없어요. PC에서 폴더를 확인해 주세요.')
      : out(503, { error: 'unavailable' }));
    const busy = () => out(429, { error: 'busy' }, { 'retry-after': '5' });
    // imaging.js: the file's fault, or a limit of ours
    const undecoded = e => {
      if (e.message === 'not an image') return out(415, { error: 'not-image' });
      if (e.message === 'too many pixels') return out(413, { error: 'too-many-pixels' });
      const error = e.message === 'busy' ? 'busy' : 'too-heavy';
      console.log(`photo not decoded: ${error}`);
      return out(503, { error }, { 'retry-after': '5' });
    };

    // the whole body, or undefined when the request has already been answered or is gone
    async function body(max) {
      const bytes = await receive(req, max);
      if (bytes === 'big') { out(413, { error: 'too-big' }, { connection: 'close' }); return; }
      return bytes ?? undefined;
    }

    async function upload() {
      if (!store.cats().length) return out(409, { error: 'no-cats' });
      // only a hint to skip a file we have: what is stored goes by the bytes that arrive
      const hint = url.searchParams.get('sha'), have = hint && store.idOf(hint);
      if (have) return out(200, { id: have, isNew: false });
      if (freeBytes() < MIN_FREE) return out(507, { error: 'disk-full' });
      if (heavy) return busy();
      heavy = true;
      try {
        const bytes = await body(MAX_UPLOAD);
        if (!bytes) return true;
        if (!bytes.length) return out(400, { error: 'empty' });
        const known = store.idOf(createHash('sha256').update(bytes).digest('hex'));
        if (known) return out(200, { id: known, isNew: false });
        let image;
        try { image = await imaging.photo(bytes); } catch (e) { return undecoded(e); }
        const added = store.add(bytes, image);
        if (added.isNew) worker.poke();
        return out(200, added);
      } finally {
        heavy = false;
      }
    }

    async function saveCats() {
      if (heavy) return busy();
      heavy = true;
      try {
        const bytes = await body(MAX_CATS_BODY);
        if (!bytes) return true;
        const given = json(bytes), cats = catsOf(given);
        if (!cats) return out(400, { error: 'bad' });
        // the list replaces the stored one: a page that has not seen a cat would remove it
        if (given.known && String(store.cats().map(c => c.id)) !== String([...given.known].sort((a, b) => a - b))) return out(409, { error: 'cats-changed' });
        for (const cat of cats) {
          if (!cat.photo) continue;
          if (!isPicture(cat.photo)) return out(415, { error: 'not-image' });
          try { cat.photo = await imaging.reference(cat.photo); } catch (e) { return undecoded(e); }
        }
        try { store.saveCats(cats); } catch (e) {
          if (e.message === 'bad cats') return out(400, { error: 'bad' });
          throw e;
        }
        worker.poke();
        return out(200, { cats: catList(store) });
      } finally {
        heavy = false;
      }
    }

    async function edit(id) {
      const bytes = await body(MAX_EDIT_BODY);
      if (!bytes) return true;
      const given = json(bytes);
      if (!only(given, ['memo', 'takenOn']) || !Object.keys(given).length) return out(400, { error: 'bad' });
      const photo = store.get(id);
      if (!photo) return out(404);
      const change = {};
      if (given.memo !== undefined) {
        change.memo = memoOf(given.memo, ['모름', ...store.cats().map(c => c.name), ...(photo.memo?.cats.map(c => c.name) ?? [])]);
        if (!change.memo) return out(400, { error: 'bad' });
      }
      if (given.takenOn !== undefined) {
        if (given.takenOn !== null && !isDay(given.takenOn)) return out(400, { error: 'bad' });
        change.takenOn = given.takenOn;
      }
      store.edit(id, change);
      worker.poke();
      return out(200, { photo: store.get(id) });
    }

    function again(id) {
      const photo = store.get(id);
      if (!photo) return out(404);
      if (photo.edited) return out(409, { error: 'edited' }); // what a person wrote stays
      store.again(id);
      worker.poke();
      return out(200, { photo: store.get(id) });
    }

    async function picture(path) {
      let bytes;
      try { bytes = await readFile(path); } catch (e) {
        if (e.code === 'ENOENT') return out(404);
        throw e;
      }
      return send(200, 'image/jpeg', bytes, { 'cache-control': 'private, no-store' });
    }

    try {
      if (!isOwner) return refuse(404);
      const cookie = req.headers.cookie;
      const [, photoId] = path.match(/^\/photos\/media\/([1-9]\d{0,14})$/) ?? [];
      const size = url.searchParams.get('size'), sized = size === 'thumb' || size === 'large';

      if (!isOwner(cookie)) {
        const room = url.searchParams.get('room');
        if (reads && photoId && sized && room && store && mayView(room, cookie, Number(photoId))) return await picture(store.file(Number(photoId), size));
        if (known(cookie)) return refuse(403);
        if (reads && path === '/photos.html') return send(303, null, '', { location: '/login.html?next=' + encodeURIComponent(path) });
        return refuse(401);
      }
      if (!reads && !ourPage(req)) return refuse(403);
      if (!store) return unavailable();

      if (reads && path === '/photos.html') {
        let html;
        try { html = await readFile(page); } catch { return out(404); }
        // no other page may put this one in a frame and have its buttons pressed
        return send(200, 'text/html; charset=utf-8', html, { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" });
      }
      if (reads && photoId) return sized && store.get(Number(photoId)) ? await picture(store.file(Number(photoId), size)) : out(404);
      const [, catId] = path.match(/^\/photos\/media\/cat\/([1-9]\d{0,14})$/) ?? [];
      if (reads && catId) {
        const photo = store.cats().find(c => c.id === Number(catId))?.photo;
        return photo ? send(200, 'image/jpeg', photo, { 'cache-control': 'private, no-store' }) : out(404);
      }
      if (reads && path === '/photos/api/list') {
        return out(200, { cats: catList(store), photos: store.all(), rev: store.rev(), state: worker.state(), actions: ACTIONS, postures: POSTURES });
      }
      // what the page asks every few seconds, instead of the whole list
      if (reads && path === '/photos/api/state') return out(200, { ...worker.state(), ...store.counts(), rev: store.rev(), cats: catList(store) });
      if (req.method === 'PUT' && path === '/photos/api/cats') return await saveCats();
      if (req.method === 'POST' && path === '/photos/api/upload') return await upload();
      const [, what, id] = path.match(/^\/photos\/api\/(photo|again)\/([1-9]\d{0,14})$/) ?? [];
      if (req.method === 'POST' && what === 'photo') return await edit(Number(id));
      if (req.method === 'POST' && what === 'again') return again(Number(id));
      if (req.method === 'DELETE' && what === 'photo') {
        if (!store.get(Number(id))) return out(404);
        store.remove(Number(id));
        return out(200);
      }
      return out(404);
    } catch (e) {
      console.log(`photos request failed ${e.code ?? 'error'}`); // a message may quote a memo or a path
      if (res.headersSent) res.destroy();
      else unavailable();
      return true;
    }
  };
}
