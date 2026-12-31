// Puts the cat photo parts together for the server. Whatever is wrong with them, calls go on: the photo requests then
// answer 503, and with no owner named they are not there at all.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const answer = status => async (req, res) => {
  const path = URL.canParse(req.url, 'http://x') ? new URL(req.url, 'http://x').pathname : '';
  if (path !== '/photos.html' && !path.startsWith('/photos/')) return false;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...req.method !== 'GET' && { connection: 'close' } });
  res.end('{}');
  return true;
};

// whole or not at all: a temporary name first
function writeWhole(file, content) {
  const sync = (path, flags, data) => {
    const fd = openSync(path, flags, 0o600);
    try {
      if (data !== undefined) writeFileSync(fd, data);
      fsyncSync(fd);
    } finally { closeSync(fd); }
  };
  sync(`${file}.new`, 'w', content);
  renameSync(`${file}.new`, file);
  sync(dirname(file), 'r');
}

// The owner is the agent account of that name (who: phone.js, signed in with its own password), and the first such
// account at that: its id is kept beside the photos. Should the list of accounts be lost, or the account taken out,
// whoever registers the name next does not get them. Deleting the file 'owner' by hand lets a new account in.
// Throws, for the account of that name only, when the file cannot be read or written: that is a fault, not a refusal.
function ownerCheck(named, who, file) {
  let told = false;
  return cookie => {
    const account = who(cookie);
    if (!named(account)) return false;
    let kept;
    try { kept = readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      writeWhole(file, account.id);
      return true;
    }
    // never written so: something else emptied it, and who it named is not known
    if (!kept) throw Object.assign(new Error('owner file empty'), { code: 'EEMPTY' });
    if (kept === account.id) return true;
    if (!told) console.log('photos: an account of the owner\'s name is not the one kept');
    told = true;
    return false;
  };
}

// -> { handle(req, res) -> true when it was a photo request, stop: null unless running,
//      owns(cookie header): the photo pages, and photos in calls, are there for this one }
// view: what calls show (view.js), which gets the photos and the model here
export async function openPhotos({ owner, dir, url, model, who, busy, mayView, page, view }) {
  owner = owner?.trim().normalize();
  const nobody = () => false;
  if (!owner) return { handle: answer(404), stop: null, owns: nobody };
  // Hangul typed on one device may arrive in pieces from another: the same name all the same
  const named = account => account?.name.normalize() === owner;
  const unavailable = e => console.log(`photos unavailable: ${e.code ?? e.name}`);
  const known = cookie => Boolean(who(cookie));
  try {
    const { createPhotoHttp } = await import('./http.js');
    try {
      const [{ createStore }, { createWorker }, { createAi }, { createImaging }] = await Promise.all(
        ['./store.js', './worker.js', './ai.js', './imaging.js'].map(m => import(m)));
      const store = createStore(dir);
      const ai = createAi({ url, model });
      const worker = createWorker({ store, ai, busy });
      const imaging = createImaging();
      const isOwner = ownerCheck(named, who, join(dir, 'owner'));
      const handle = createPhotoHttp({ store, worker, imaging, known, mayView, page, isOwner,
        freeBytes: () => { const s = statfsSync(dir); return s.bavail * s.bsize; } });
      worker.start();
      view?.open({ store, ai, idle: worker.idle });
      console.log('photos on');
      // asked on every look at the phone page and for every call's connection: a fault of the check must not reach them
      const owns = cookie => { try { return isOwner(cookie); } catch { return false; } };
      // stop: the photo being analysed is not waited for: it still wants a memo, and gets one after the next start
      return { handle, owns, stop: () => { imaging.close(); worker.stop(); store.close(); } };
    } catch (e) {
      unavailable(e);
      // nothing to show, so the name alone tells who may hear that
      return { handle: createPhotoHttp({ store: null, isOwner: c => named(who(c)), known }), stop: null, owns: nobody };
    }
  } catch (e) {
    unavailable(e);
    return { handle: answer(503), stop: null, owns: nobody };
  }
}
