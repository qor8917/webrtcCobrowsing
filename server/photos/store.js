// The photos, their memos and the cats: files named by number under one folder, and a SQLite list beside them. Errors
// end up in logs: they carry no name, memo or file name.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { isDay } from './images.js';

const EXTS = ['jpg', 'png', 'webp', 'heic'];
const COPIES = ['large', 'thumb'];

// AUTOINCREMENT: a number is never used again, so an old address or view cannot show another photo
const SCHEMA = `
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL UNIQUE, ext TEXT NOT NULL, taken_on TEXT,
  state TEXT NOT NULL DEFAULT 'waiting', edited INTEGER NOT NULL DEFAULT 0, memo TEXT,
  redo INTEGER NOT NULL DEFAULT 0); -- a new memo is wanted, and the old one is searched until it comes
CREATE TABLE IF NOT EXISTS cats (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, nicknames TEXT NOT NULL, looks TEXT NOT NULL, photo BLOB);
CREATE TABLE IF NOT EXISTS removing (id INTEGER PRIMARY KEY);
`;

const isMemo = memo => Array.isArray(memo?.cats);
const toPhoto = r => r && { id: r.id, takenOn: r.taken_on, state: r.state, edited: !!r.edited, memo: r.memo && JSON.parse(r.memo) };
const toCat = r => ({ id: r.id, name: r.name, nicknames: JSON.parse(r.nicknames), looks: r.looks, ...r.photo && { photo: r.photo } });

// on the disk before the list says so
function writeSafely(path, bytes) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  } finally {
    closeSync(fd);
  }
}
function syncDir(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function createStore(dir) {
  for (const d of [dir, ...['original', ...COPIES].map(k => join(dir, k))]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  const list = join(dir, 'photos.db');
  closeSync(openSync(list, 'a', 0o600)); // SQLite would make it readable to all; its journal takes the same mode
  chmodSync(list, 0o600);
  const db = new Database(list);
  db.pragma('synchronous = FULL');
  db.exec(SCHEMA);

  const q = sql => db.prepare(sql);
  const one = q('SELECT * FROM photos WHERE id = ?');
  const bySha = q('SELECT id FROM photos WHERE sha256 = ?').pluck();
  const catRows = q('SELECT * FROM cats ORDER BY id');
  const get = id => Number.isSafeInteger(id) ? toPhoto(one.get(id)) ?? null : null;
  const cats = () => catRows.all().map(toCat);
  // every write goes through this connection; the number starts over with each opening, so it says which one too
  const opened = randomBytes(6).toString('hex'), changes = q('SELECT total_changes()').pluck();
  const counts = q("SELECT count(*) AS total, count(*) FILTER (WHERE state = 'failed') AS failed FROM photos");

  const copyPath = (id, kind) => join(dir, kind, `${id}.jpg`);
  const originalPath = (id, ext) => join(dir, 'original', `${id}.${ext}`);
  const pathsOf = id => [...EXTS.map(ext => originalPath(id, ext)), ...COPIES.map(k => copyPath(id, k))];
  const syncFolders = () => ['original', ...COPIES].forEach(k => syncDir(join(dir, k)));

  // A file the list does not know (the list was lost, or an upload was stopped) is never deleted or written over:
  // numbers go on above it
  function skipPast() {
    const top = Math.max(0, ...['original', ...COPIES].flatMap(k => readdirSync(join(dir, k)))
      .map(f => Number(/^(\d{1,15})\./.exec(f)?.[1] ?? 0)));
    if (!top) return;
    db.transaction(() => {
      q("INSERT INTO sqlite_sequence (name, seq) SELECT 'photos', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'photos')").run();
      q("UPDATE sqlite_sequence SET seq = ? WHERE name = 'photos' AND seq < ?").run(top, top);
    })();
  }

  // Removing takes the photo off the list first and the files second; the number is kept until both are done
  function finishRemoving(id) {
    pathsOf(id).forEach(path => rmSync(path, { force: true }));
    syncFolders(); // or a power cut could bring a file back with nothing left to say it was to go
    q('DELETE FROM removing WHERE id = ?').run(id);
  }
  for (const id of q('SELECT id FROM removing').pluck().all()) {
    try { finishRemoving(id); } catch { console.error('photos: files of a removed photo could not be deleted'); }
  }

  skipPast();

  // The files are written inside the transaction: stopped in between, there is no row, and the number comes again
  const insert = db.transaction((sha, bytes, { ext, takenOn, large, thumb }) => {
    const id = Number(q('INSERT INTO photos (sha256, ext, taken_on) VALUES (?, ?, ?)').run(sha, ext, takenOn).lastInsertRowid);
    const written = [];
    try {
      if (pathsOf(id).some(existsSync)) throw Object.assign(new Error(), { code: 'EEXIST' });
      for (const [path, data] of [[originalPath(id, ext), bytes], [copyPath(id, 'large'), large], [copyPath(id, 'thumb'), thumb]]) {
        writeSafely(path, data);
        written.push(path);
      }
      syncFolders();
    } catch (e) {
      try { written.forEach(path => rmSync(path, { force: true })); } catch { /* skipped past */ }
      const code = e.code ?? 'error';
      throw Object.assign(new Error(`photo not written: ${code}`), { code });
    }
    return id;
  });

  const take = db.transaction(id => {
    if (!q('DELETE FROM photos WHERE id = ?').run(id).changes) return false;
    q('INSERT INTO removing (id) VALUES (?)').run(id);
    return true;
  });

  // Memos call a cat by its name, so a new name is written into them too. All at once: two cats may swap names
  function rename(names) {
    const update = q('UPDATE photos SET memo = ? WHERE id = ?');
    for (const { id, memo } of q('SELECT id, memo FROM photos WHERE memo IS NOT NULL').all()) {
      const next = JSON.parse(memo);
      if (!next.cats.some(c => names.has(c.name))) continue;
      next.cats = next.cats.map(c => names.has(c.name) ? { ...c, name: names.get(c.name) } : c);
      update.run(JSON.stringify(next), id);
    }
  }

  // The list is all the cats: one with a stored id is that cat, one without an id is new, a stored one left out is
  // removed. Without a photo field the stored picture stays; null removes it.
  const saveCats = db.transaction(given => {
    const names = given.map(c => String(c.name ?? '').trim()), ids = given.map(c => c.id).filter(id => id !== undefined);
    if (names.some(n => !n || n === '모름') || new Set(names).size !== names.length || new Set(ids).size !== ids.length
      || given.some(c => c.photo != null && !Buffer.isBuffer(c.photo))) throw new Error('bad cats');

    const before = new Map(catRows.all().map(r => [r.id, r])), renamed = new Map();
    // an id that is not a stored one, or all of them forgotten, would quietly make new cats and drop the pictures
    if (!ids.every(id => before.has(id)) || (before.size && given.length && !ids.length)) throw new Error('bad cats');
    given.forEach((cat, i) => {
      const old = before.get(cat.id);
      const row = [names[i], JSON.stringify(cat.nicknames ?? []), cat.looks ?? '', cat.photo === undefined ? old?.photo ?? null : cat.photo];
      if (!old) return q('INSERT INTO cats (name, nicknames, looks, photo) VALUES (?, ?, ?, ?)').run(...row);
      before.delete(cat.id);
      if (old.name !== names[i]) renamed.set(old.name, names[i]);
      q('UPDATE cats SET name = ?, nicknames = ?, looks = ?, photo = ? WHERE id = ?').run(...row, cat.id);
    });
    for (const id of before.keys()) q('DELETE FROM cats WHERE id = ?').run(id);
    // Memos already calling a cat by the name it takes, with no cat of that name kept, are a removed cat's
    for (const name of [...renamed.values()]) if (!renamed.has(name)) renamed.set(name, '모름');
    if (renamed.size) rename(renamed);
  });

  // The one photo out for analysis, with the cats as they were then: its memo comes back with those names. Until it
  // is answered for, next() gives no other: a second one would replace the names the first memo is read by.
  // out.again: asked for once more while out, so the answer on its way does not settle it.
  let out = null;
  const release = id => { if (out?.id === id) out = null; };
  function current(id, memo) {
    if (out?.id !== id) return memo;
    const then = new Map(out.cats.map(c => [c.name, c.id])), now = cats();
    const nameOf = new Map(now.map(c => [c.id, c.name])), idOf = new Map(now.map(c => [c.name, c.id]));
    const named = name => {
      if (nameOf.has(then.get(name))) return nameOf.get(then.get(name));
      // a removed cat's name that another of those cats has since taken
      return then.has(name) && out.cats.some(c => c.id === idOf.get(name)) ? '모름' : name;
    };
    return { ...memo, cats: memo.cats.map(c => ({ ...c, name: named(c.name) })) };
  }

  return {
    cats,
    saveCats,

    add(bytes, image) {
      const sha = createHash('sha256').update(bytes).digest('hex');
      const found = bySha.get(sha);
      if (found) return { id: found, isNew: false };
      // the extension becomes part of a path
      if (!EXTS.includes(image.ext) || (image.takenOn !== null && !isDay(image.takenOn))) throw new Error('bad image');
      try {
        return { id: insert(sha, bytes, image), isNew: true };
      } catch (e) {
        // the row is rolled back; if a file is in the way, the next try goes above it
        try { skipPast(); } catch { /* the error below says more */ }
        throw e;
      }
    },
    idOf: sha => bySha.get(sha) ?? null,
    isEmpty: () => q('SELECT 1 FROM photos LIMIT 1').get() === undefined,
    // none has a memo yet, and some are waiting for theirs
    isUnread: () => q(`SELECT EXISTS (SELECT 1 FROM photos WHERE state = 'waiting') AND NOT EXISTS (SELECT 1 FROM photos WHERE memo IS NOT NULL)`).pluck().get() === 1,
    all: () => q('SELECT * FROM photos ORDER BY id').all().map(toPhoto),
    // cheap to ask: how many there are, and a value that is another one whenever the list may be
    counts: () => counts.get(),
    rev: () => `${opened}.${changes.get()}`,
    get,
    // only the days, of those still there: a call asks for up to 240 at every tap, and memos are slow to read
    days: ids => q('SELECT id, taken_on AS takenOn FROM photos WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)),
    // how many want a memo, those to be analysed again among them
    waiting: () => q("SELECT count(*) FROM photos WHERE state = 'waiting' OR redo = 1").pluck().get(),

    // The lowest photo that wants a memo, or null when there is none or one is still out. Those in `later` come after
    // all the others, in the order given.
    next(later = []) {
      if (out) return null;
      const wanting = q("SELECT id FROM photos WHERE state = 'waiting' OR redo = 1 ORDER BY id").pluck().all();
      const id = wanting.find(i => !later.includes(i)) ?? later.find(i => wanting.includes(i)) ?? null;
      if (id !== null) out = { id, cats: cats() };
      return id;
    },
    handedCats: id => out?.id === id ? out.cats : null,
    putBack: release, // not analysed after all (the model is off): next() gives it again
    // what a person wrote is never written over (edited). False: the memo was not wanted any more
    setMemo(id, memo) {
      if (!isMemo(memo)) throw new Error('bad memo');
      const redo = out?.id === id && out.again ? 1 : 0;
      const { changes } = q("UPDATE photos SET memo = ?, state = 'done', redo = ? WHERE id = ? AND edited = 0")
        .run(JSON.stringify(current(id, memo)), redo, id);
      release(id);
      return changes > 0;
    },
    // a photo that has a memo keeps it and stays searchable
    fail(id) {
      const again = out?.id === id && out.again;
      release(id);
      if (again) return; // it still waits
      q("UPDATE photos SET state = CASE WHEN memo IS NULL THEN 'failed' ELSE 'done' END, redo = 0 WHERE id = ? AND edited = 0").run(id);
    },
    again(id) {
      if (out?.id === id) out.again = true;
      q(`UPDATE photos SET state = CASE WHEN memo IS NULL THEN 'waiting' ELSE state END, redo = memo IS NOT NULL
        WHERE id = ? AND edited = 0`).run(id);
    },
    // only what is given changes; takenOn null means the day is not known
    edit(id, { memo, takenOn }) {
      if (memo != null && !isMemo(memo)) throw new Error('bad memo');
      if (takenOn != null && !isDay(takenOn)) throw new Error('bad date');
      db.transaction(() => {
        if (memo != null) q("UPDATE photos SET memo = ?, edited = 1, state = 'done', redo = 0 WHERE id = ?").run(JSON.stringify(memo), id);
        if (takenOn !== undefined) q('UPDATE photos SET taken_on = ? WHERE id = ?').run(takenOn, id);
      })();
    },
    remove(id) {
      release(id);
      if (take(id)) finishRemoving(id);
    },
    file(id, kind) {
      if (!COPIES.includes(kind) || !get(id)) throw new Error('no such photo');
      return copyPath(id, kind);
    },
    close: () => db.close(),
  };
}
