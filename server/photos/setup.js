// Puts the cat photo parts together for the server. Whatever is wrong with them, calls go on: the photo requests then
// answer 503, and with no owner named they are not there at all.
import { readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const answer = status => async (req, res) => {
  const path = URL.canParse(req.url, 'http://x') ? new URL(req.url, 'http://x').pathname : '';
  if (path !== '/photos.html' && !path.startsWith('/photos/')) return false;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...req.method !== 'GET' && { connection: 'close' } });
  res.end('{}');
  return true;
};

// The owner is the agent account of that name (who: phone.js, signed in with its own password), and the first such
// account at that: its id is kept beside the photos. Should the list of accounts be lost, or the account taken out,
// whoever registers the name next does not get them. Deleting the file 'owner' by hand lets a new account in.
function ownerCheck(name, who, file) {
  let told = false;
  return cookie => {
    const account = who(cookie);
    if (account?.name !== name) return false;
    let kept;
    try { kept = readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') return false;
      try { writeFileSync(file, account.id, { flag: 'wx', mode: 0o600 }); } catch (e) {
        if (e.code !== 'EEXIST') rmSync(file, { force: true }); // half written, it would shut the owner out
        return false;
      }
      return true;
    }
    if (kept === account.id) return true;
    if (!told) console.log('photos: an account of the owner\'s name is not the one kept');
    told = true;
    return false;
  };
}

// -> { handle(req, res) -> true when it was a photo request, stop: null unless running, isOwner(cookie header): only then }
// view: what calls show (view.js), which gets the photos and the model here
export async function openPhotos({ owner, dir, url, model, who, busy, mayView, page, view }) {
  owner = owner?.trim();
  if (!owner) return { handle: answer(404), stop: null };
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
      const isOwner = ownerCheck(owner, who, join(dir, 'owner'));
      const handle = createPhotoHttp({ store, worker, imaging: createImaging(), known, mayView, page,
        isOwner,
        freeBytes: () => { const s = statfsSync(dir); return s.bavail * s.bsize; } });
      worker.start();
      view?.open({ store, ai, idle: worker.idle });
      console.log('photos on');
      // the photo being analysed is not waited for: it still wants a memo, and gets one after the next start
      return { handle, stop: () => { worker.stop(); store.close(); },
        // asked for every call's connection: a fault with the photos must not reach it
        isOwner: cookie => { try { return isOwner(cookie); } catch { return false; } } };
    } catch (e) {
      unavailable(e);
      // nothing to show, so the name alone tells who may hear that
      return { handle: createPhotoHttp({ store: null, isOwner: c => who(c)?.name === owner, known }), stop: null };
    }
  } catch (e) {
    unavailable(e);
    return { handle: answer(503), stop: null };
  }
}
