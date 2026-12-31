// The photos, their memos and the cats: files named by number under one folder, and a SQLite list beside them. Errors
// end up in logs: they carry no name, memo or file name.
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { isDay } from './images.js';

const EXTS = ['jpg', 'png', 'webp', 'heic'];
const COPIES = ['large', 'thumb'];

// AUTOINCREMENT: a number is never used again, so an old address or view cannot show another photo
const SCHEMA = `
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL UNIQUE, ext TEXT NOT NULL, taken_on TEXT,
  state TEXT NOT NULL DEFAULT 'waiting', edited INTEGER NOT NULL DEFAULT 0, memo TEXT);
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

  const copyPath = (id, kind) => join(dir, kind, `${id}.jpg`);
  const originalPath = (id, ext) => join(dir, 'original', `${id}.${ext}`);
  const unlink = id => [...EXTS.map(ext => originalPath(id, ext)), ...COPIES.map(k => copyPath(id, k))]
    .forEach(path => rmSync(path, { force: true }));

  // Removing takes the photo off the list first and the files second; the number is kept until both are done
  function finishRemoving(id) {
    unlink(id);
    q('DELETE FROM removing WHERE id = ?').run(id);
  }
  for (const id of q('SELECT id FROM removing').pluck().all()) {
    try { finishRemoving(id); } catch { console.error('photos: files of a removed photo could not be deleted'); }
  }

  // The files are written inside the transaction: stopped in between, there is no row, and the number comes again
  const insert = db.transaction((sha, bytes, { ext, takenOn, large, thumb }) => {
    const id = Number(q('INSERT INTO photos (sha256, ext, taken_on) VALUES (?, ?, ?)').run(sha, ext, takenOn).lastInsertRowid);
    try {
      unlink(id); // left there by an upload that was stopped
      for (const [path, data] of [[originalPath(id, ext), bytes], [copyPath(id, 'large'), large], [copyPath(id, 'thumb'), thumb]]) {
        writeSafely(path, data);
      }
      for (const k of ['original', ...COPIES]) syncDir(join(dir, k));
    } catch (e) {
      try { unlink(id); } catch { /* the next upload tries again */ }
      throw new Error(`photo not written: ${e.code ?? 'error'}`);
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

  // A cat with the id of a stored one is that cat, any other is new, and a stored one left out is removed. Without a
  // photo field the stored picture stays; null removes it.
  const saveCats = db.transaction(given => {
    const names = given.map(c => String(c.name ?? '').trim()), ids = given.map(c => c.id).filter(id => id !== undefined);
    if (names.some(n => !n || n === '모름') || new Set(names).size !== names.length || new Set(ids).size !== ids.length
      || given.some(c => c.photo != null && !Buffer.isBuffer(c.photo))) throw new Error('bad cats');

    const before = new Map(catRows.all().map(r => [r.id, r])), renamed = new Map();
    given.forEach((cat, i) => {
      const old = before.get(cat.id);
      const row = [names[i], JSON.stringify(cat.nicknames ?? []), cat.looks ?? '', cat.photo === undefined ? old?.photo ?? null : cat.photo];
      if (!old) return q('INSERT INTO cats (name, nicknames, looks, photo) VALUES (?, ?, ?, ?)').run(...row);
      before.delete(cat.id);
      if (old.name !== names[i]) renamed.set(old.name, names[i]);
      q('UPDATE cats SET name = ?, nicknames = ?, looks = ?, photo = ? WHERE id = ?').run(...row, cat.id);
    });
    for (const id of before.keys()) q('DELETE FROM cats WHERE id = ?').run(id);
    if (renamed.size) rename(renamed);
  });

  // the cats' names when a photo was handed out for analysis: the memo comes back with those
  const handed = new Map();
  function current(id, memo) {
    const then = handed.get(id);
    handed.delete(id);
    if (!then) return memo;
    const now = new Map(cats().map(c => [c.id, c.name]));
    return { ...memo, cats: memo.cats.map(c => ({ ...c, name: now.get(then.get(c.name)) ?? c.name })) };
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
      return { id: insert(sha, bytes, image), isNew: true };
    },
    has: sha => bySha.get(sha) !== undefined,
    all: () => q('SELECT * FROM photos ORDER BY id').all().map(toPhoto),
    get,

    next() {
      const id = q("SELECT id FROM photos WHERE state = 'waiting' ORDER BY id LIMIT 1").pluck().get() ?? null;
      if (id !== null) handed.set(id, new Map(cats().map(c => [c.name, c.id])));
      return id;
    },
    // what a person wrote is never written over (edited)
    setMemo(id, memo) {
      if (!isMemo(memo)) throw new Error('bad memo');
      q("UPDATE photos SET memo = ?, state = 'done' WHERE id = ? AND edited = 0").run(JSON.stringify(current(id, memo)), id);
    },
    fail(id) {
      handed.delete(id);
      q("UPDATE photos SET state = 'failed' WHERE id = ? AND edited = 0").run(id);
    },
    again(id) { q("UPDATE photos SET state = 'waiting' WHERE id = ? AND edited = 0").run(id); },
    // only what is given changes; takenOn null means the day is not known
    edit(id, { memo, takenOn }) {
      if (memo != null && !isMemo(memo)) throw new Error('bad memo');
      if (takenOn != null && !isDay(takenOn)) throw new Error('bad date');
      db.transaction(() => {
        if (memo != null) q("UPDATE photos SET memo = ?, edited = 1, state = 'done' WHERE id = ?").run(JSON.stringify(memo), id);
        if (takenOn !== undefined) q('UPDATE photos SET taken_on = ? WHERE id = ?').run(takenOn, id);
      })();
    },
    remove(id) {
      handed.delete(id);
      if (take(id)) finishRemoving(id);
    },
    file(id, kind) {
      if (!COPIES.includes(kind) || !get(id)) throw new Error('no such photo');
      return copyPath(id, kind);
    },
    close: () => db.close(),
  };
}
