import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import exifr from 'exifr';
import { readImage } from '../photos/images.js';
import { createStore } from '../photos/store.js';
import { search } from '../photos/search.js';

// every picture here is made up: sharp's flat colours, and two HEIC files of one colour (sharp cannot write HEVC)
const fixture = name => readFileSync(new URL(`fixtures/${name}`, import.meta.url));
const picture = (width = 64, height = 32, background = '#c84') => sharp({ create: { width, height, channels: 3, background } });
const jpeg = (...a) => picture(...a).jpeg().toBuffer();
const size = async b => { const { width, height } = await sharp(b).metadata(); return [width, height]; };
const sha = b => createHash('sha256').update(b).digest('hex');
const GPS = { GPSLatitudeRef: 'N', GPSLatitude: '37/1 30/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '127/1 0/1 0/1' };
const shot = date => ({ IFD2: { DateTimeOriginal: date } });

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), 'photos-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'photos');
}
function setup(t) {
  const dir = folder(t), opened = [];
  const open = () => { const s = createStore(dir); opened.push(s); return s; };
  t.after(() => opened.forEach(s => s.close()));
  return { dir, open, store: open() };
}
async function put(store, colour = '#c84') {
  const bytes = await jpeg(64, 32, colour);
  return { bytes, ...store.add(bytes, await readImage(bytes)) };
}
const files = dir => ['original', 'large', 'thumb'].flatMap(k => readdirSync(join(dir, k)).map(f => `${k}/${f}`)).sort();
const memoOf = (...names) => ({ cats: names.map(name => ({ name, action: '잠', posture: '식빵', face: '', note: '' })), place: '소파', note: '' });
const asked = name => ({ cats: [name], actions: [], postures: [], words: [], when: null });
const NEW = [{ name: '나비', nicknames: ['치즈'], looks: '주황' }, { name: '까미', nicknames: [], looks: '검정' }];

test('촬영 날짜를 읽고, 없으면 null', async () => {
  for (const format of ['jpeg', 'png', 'webp']) {
    const dated = await picture().withExif(shot('2025:12:25 23:59:00'))[format]().toBuffer();
    assert.equal((await readImage(dated)).takenOn, '2025-12-25', format);
    assert.equal((await readImage(await picture()[format]().toBuffer())).takenOn, null, format);
  }
  // no real day, and the date the file was changed, say nothing
  for (const exif of [shot('0000:00:00 00:00:00'), shot('2025:02:30 10:00:00'), { IFD0: { DateTime: '2025:12:25 10:00:00' } }]) {
    assert.equal((await readImage(await picture().withExif(exif).jpeg().toBuffer())).takenOn, null);
  }
});

test('형식은 내용으로 판단한다', async () => {
  for (const [format, ext] of [['jpeg', 'jpg'], ['png', 'png'], ['webp', 'webp']]) {
    assert.equal((await readImage(await picture()[format]().toBuffer())).ext, ext);
  }
});

test('눕혀 찍은 사진은 바로 세우고, 사본에는 숨은 정보가 없다', async () => {
  const bytes = await picture(64, 32).withExif({ IFD0: { Make: 'x' }, ...shot('2025:12:25 10:00:00'), IFD3: GPS }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const before = await exifr.parse(bytes, { translateValues: false });
  assert.equal(before.Orientation, 6); // the picture really carries what must not come out
  assert.ok(before.latitude);
  const image = await readImage(bytes);
  assert.deepEqual(await size(image.large), [32, 64]);
  assert.deepEqual(await size(image.thumb), [32, 64]);
  for (const copy of [image.large, image.thumb]) {
    assert.equal(await exifr.parse(copy), undefined);
    const meta = await sharp(copy).metadata();
    assert.deepEqual([meta.format, meta.exif, meta.xmp, meta.iptc, meta.icc, meta.orientation], ['jpeg', undefined, undefined, undefined, undefined, undefined]);
  }
});

test('HEIC: 날짜를 읽고 JPEG 사본을 만든다', async () => {
  const image = await readImage(fixture('plain.heic'));
  assert.equal(image.ext, 'heic');
  assert.equal(image.takenOn, '2025-12-25');
  assert.deepEqual(await size(image.large), [640, 320]);
  assert.deepEqual(await size(image.thumb), [400, 200]);
  assert.equal(await exifr.parse(image.large), undefined);
});

test('큰 사본은 긴 쪽 1600, 작은 사본은 400', async () => {
  const wide = await readImage(await jpeg(3200, 1600));
  assert.deepEqual([await size(wide.large), await size(wide.thumb)], [[1600, 800], [400, 200]]);
  const tall = await readImage(await jpeg(100, 200)); // never made bigger
  assert.deepEqual([await size(tall.large), await size(tall.thumb)], [[100, 200], [100, 200]]);
});

test('이미지가 아니면 거절한다', async () => {
  const whole = await jpeg(640, 480);
  const bad = {
    text: Buffer.from('안녕하세요, 사진이 아니에요'), empty: Buffer.alloc(0),
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'),
    gif: await picture().gif().toBuffer(), tiff: await picture().tiff().toBuffer(), avif: await picture().avif().toBuffer(),
    'jpeg header only': Buffer.concat([whole.subarray(0, 3), Buffer.alloc(100)]),
    'cut off': whole.subarray(0, whole.length >> 1),
    'heic header only': fixture('plain.heic').subarray(0, 40),
  };
  for (const [name, bytes] of Object.entries(bad)) await assert.rejects(readImage(bytes), { message: 'not an image' }, name);
});

test('화소가 너무 많은 진짜 사진은 따로 알려 준다', async () => {
  const bad = { png: await picture(7200, 7000).png().toBuffer(), jpeg: await picture(7200, 7000).jpeg().toBuffer(), heic: fixture('too-many-pixels.heic') };
  for (const [name, bytes] of Object.entries(bad)) await assert.rejects(readImage(bytes), { message: 'too many pixels' }, name);
});

test('같은 파일은 한 번만 저장한다', async t => {
  const { dir, store } = setup(t);
  const bytes = await jpeg(), image = await readImage(bytes);
  assert.equal(store.idOf(sha(bytes)), null);
  const first = store.add(bytes, image);
  assert.deepEqual(first, { id: 1, isNew: true });
  assert.notEqual(store.idOf(sha(bytes)), null);
  assert.deepEqual(store.add(bytes, image), { id: 1, isNew: false });
  assert.equal(store.all().length, 1);
  assert.deepEqual(files(dir), ['large/1.jpg', 'original/1.jpg', 'thumb/1.jpg']);
  assert.deepEqual(readFileSync(join(dir, 'original/1.jpg')), bytes);
  assert.equal(store.file(1, 'large'), join(dir, 'large/1.jpg'));
  assert.equal(store.file(1, 'thumb'), join(dir, 'thumb/1.jpg'));
});

test('폴더는 0700, 파일은 0600', async t => {
  const { dir, store } = setup(t);
  await put(store);
  for (const d of ['', 'original', 'large', 'thumb']) assert.equal(statSync(join(dir, d)).mode & 0o777, 0o700, d);
  for (const f of ['photos.db', ...files(dir)]) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
});

test('밖에서 온 이름은 경로가 되지 않는다', async t => {
  const { dir, store } = setup(t);
  const bytes = await jpeg(), image = await readImage(bytes);
  assert.throws(() => store.add(bytes, { ...image, ext: '../../x' }));
  assert.deepEqual([store.all(), files(dir)], [[], []]);
  store.add(bytes, image);
  for (const [id, kind] of [[1, '..'], [1, 'original'], ['1', 'large'], ['../photos.db', 'large'], [2, 'large'], [1.5, 'thumb']]) {
    assert.throws(() => store.file(id, kind), `${id} ${kind}`);
  }
});

test('파일을 다 쓰지 못하면 목록에 남지 않는다', async t => {
  const { dir, store } = setup(t);
  const bytes = await jpeg(), image = await readImage(bytes);
  chmodSync(join(dir, 'thumb'), 0o500); // the last of the three cannot be written
  assert.throws(() => store.add(bytes, image));
  assert.deepEqual([store.all(), store.idOf(sha(bytes)), store.next()], [[], null, null]);
  chmodSync(join(dir, 'thumb'), 0o700);
  assert.deepEqual(files(dir), []);
  assert.deepEqual(store.add(bytes, image), { id: 1, isNew: true });
});

test('목록이 모르는 원본은 지우지 않고 그 위 번호부터 쓴다', async t => {
  const { dir, open, store } = setup(t);
  const first = await put(store, '#111');
  await put(store, '#222');
  store.close();
  rmSync(join(dir, 'photos.db'));
  const again = open();
  assert.equal((await put(again, '#333')).id, 3);
  assert.deepEqual(files(dir).filter(f => f.startsWith('original/')), ['original/1.jpg', 'original/2.jpg', 'original/3.jpg']);
  assert.deepEqual(readFileSync(join(dir, 'original/1.jpg')), first.bytes);
  // one that appears under the next number while open: that upload fails, the one after goes above it
  writeFileSync(join(dir, 'original/4.png'), 'unknown');
  await assert.rejects(put(again, '#444'));
  assert.equal((await put(again, '#444')).id, 5);
  again.remove(5);
  assert.equal(readFileSync(join(dir, 'original/4.png'), 'utf8'), 'unknown');
});

test('지운 파일이 디스크에 남기 전에는 지우는 중이라는 표시를 없애지 않는다', async t => {
  const { dir, store } = setup(t);
  await put(store);
  const broken = t.mock.method(fs, 'fsyncSync', () => { throw new Error('no sync'); });
  syncBuiltinESMExports();
  try {
    assert.throws(() => store.remove(1));
  } finally {
    broken.mock.restore();
    syncBuiltinESMExports();
  }
  const db = new Database(join(dir, 'photos.db'), { readonly: true });
  assert.deepEqual(db.prepare('SELECT id FROM removing').pluck().all(), [1]);
  db.close();
});

test('알고 있는 파일이면 번호를 알려 준다', async t => {
  const { store } = setup(t);
  const { bytes } = await put(store);
  assert.deepEqual([store.idOf(sha(bytes)), store.idOf(sha(Buffer.from('x')))], [1, null]);
});

test('한 장을 내준 동안에는 다음 것을 주지 않는다', async t => {
  const { open, store } = setup(t);
  store.saveCats(NEW);
  await put(store, '#111');
  await put(store, '#222');
  assert.equal(store.next(), 1);
  assert.equal(store.next(), null);
  store.setMemo(2, memoOf('나비')); // another photo's memo does not end it
  assert.equal(store.next(), null);
  store.putBack(1); // the model is off: as it was
  assert.deepEqual(store.get(1), { id: 1, takenOn: null, state: 'waiting', edited: false, memo: null });
  assert.equal(store.next(), 1);
  store.fail(1);
  store.again(1);
  assert.equal(store.next(), 1);
  store.remove(1); // gone: nothing is left to wait for
  assert.equal(store.next(), null); // 2 has its memo
  store.again(2);
  assert.equal(store.next(), 2);
  store.close();
  assert.equal(open().next(), 2); // a restart ends it
});

test('내준 때의 고양이를 그대로 받는다', async t => {
  const { store } = setup(t);
  store.saveCats(NEW);
  await put(store);
  assert.equal(store.next(), 1);
  const [a, b] = store.cats();
  store.saveCats([{ ...a, name: b.name }, { ...b, name: a.name }]);
  assert.deepEqual(store.handedCats(1), [a, b]);
  store.setMemo(1, memoOf(a.name));
  assert.deepEqual(store.get(1).memo, memoOf(b.name));
  assert.equal(store.handedCats(1), null);
});

test('다시 시켜도 새 메모가 올 때까지 찾을 수 있고, 실패해도 남는다', async t => {
  const { store } = setup(t);
  await put(store);
  store.setMemo(1, memoOf('나비'));
  const found = () => search(store.all(), asked('나비'), '2027-01-01').ids;
  store.again(1);
  assert.deepEqual(found(), [1]);
  assert.equal(store.next(), 1);
  store.fail(1);
  assert.equal(store.get(1).state, 'done');
  assert.deepEqual(found(), [1]);
  assert.equal(store.next(), null); // not asked for again
  store.again(1);
  assert.equal(store.next(), 1);
  store.setMemo(1, memoOf('까미'));
  assert.equal(store.next(), null);
});

test('지운 고양이의 이름을 다른 고양이에게 주면 지운 쪽 사진은 모름이 된다', async t => {
  for (const saves of [1, 2]) {
    const { store } = setup(t);
    store.saveCats(NEW);
    await put(store, '#111');
    await put(store, '#222');
    store.setMemo(1, memoOf('나비'));
    store.edit(2, { memo: memoOf('까미') });
    const [, b] = store.cats();
    if (saves === 2) store.saveCats([b]);
    store.saveCats([{ ...b, name: '나비' }]);
    assert.deepEqual([store.get(1).memo, store.get(2).memo], [memoOf('모름'), memoOf('나비')], `${saves}`);
  }
});

test('지운 고양이를 같은 이름으로 다시 등록하면 예전 사진을 찾는다', async t => {
  const { store } = setup(t);
  store.saveCats(NEW);
  await put(store);
  store.setMemo(1, memoOf('나비'));
  const [, b] = store.cats();
  store.saveCats([b]);
  store.saveCats([b, NEW[0]]);
  assert.deepEqual(store.get(1).memo, memoOf('나비'));
});

test('분석하는 사이에 지운 고양이의 이름을 다른 고양이가 받으면 모름이 된다', async t => {
  const { store } = setup(t);
  store.saveCats(NEW);
  await put(store);
  assert.equal(store.next(), 1);
  const [, b] = store.cats();
  store.saveCats([{ ...b, name: '나비' }]);
  store.setMemo(1, memoOf('나비', '까미'));
  assert.deepEqual(store.get(1).memo, memoOf('모름', '나비'));
});

test('번호가 틀렸거나 하나도 없으면 고양이를 바꾸지 않는다', async t => {
  const { store } = setup(t);
  store.saveCats([{ ...NEW[0], photo: await jpeg() }, NEW[1]]);
  const before = store.cats(), [a, b] = before;
  for (const list of [[{ ...a, id: '1' }, b], [{ ...a, id: 9 }, b], [{ ...a, id: null }, b], NEW]) {
    assert.throws(() => store.saveCats(list), { message: 'bad cats' });
    assert.deepEqual(store.cats(), before);
  }
  store.saveCats([]);
  assert.deepEqual(store.cats(), []);
  store.saveCats(NEW);
  assert.equal(store.cats().length, 2);
});

test('분석 차례: 기다리는 것을 먼저 올린 것부터, 실패는 다시 시킬 수 있다', async t => {
  const { store } = setup(t);
  assert.equal(store.next(), null);
  await put(store, '#111');
  await put(store, '#222');
  assert.deepEqual(store.get(1), { id: 1, takenOn: null, state: 'waiting', edited: false, memo: null });
  assert.equal(store.next(), 1);
  store.fail(1);
  assert.equal(store.get(1).state, 'failed');
  assert.equal(store.next(), 2);
  store.setMemo(2, memoOf('나비'));
  assert.deepEqual(store.get(2), { id: 2, takenOn: null, state: 'done', edited: false, memo: memoOf('나비') });
  assert.equal(store.next(), null);
  store.again(1);
  assert.equal(store.next(), 1);
  store.again(2);
  assert.deepEqual(store.get(2).memo, memoOf('나비')); // still to be read until the new one comes
  assert.equal(store.get(3), null);
});

test('다시 열어도 고친 메모가 남고, 사람이 고친 것은 AI가 덮어쓰지 않는다', async t => {
  const { open, store } = setup(t);
  await put(store);
  store.setMemo(1, memoOf('나비'));
  store.edit(1, { memo: memoOf('까미'), takenOn: '2025-12-25' });
  store.close();
  const again = open();
  again.setMemo(1, memoOf('나비'));
  again.fail(1);
  again.again(1);
  assert.equal(again.next(), null);
  assert.deepEqual(again.all(), [{ id: 1, takenOn: '2025-12-25', state: 'done', edited: true, memo: memoOf('까미') }]);
});

test('날짜만 고치면 메모는 AI의 것 그대로다', async t => {
  const { store } = setup(t);
  await put(store);
  store.edit(1, { takenOn: '2024-02-29' });
  assert.deepEqual(store.get(1), { id: 1, takenOn: '2024-02-29', state: 'waiting', edited: false, memo: null });
  store.setMemo(1, memoOf('나비'));
  store.edit(1, { takenOn: null });
  assert.deepEqual(store.get(1), { id: 1, takenOn: null, state: 'done', edited: false, memo: memoOf('나비') });
  for (const takenOn of ['2025-02-29', '어제', 20250101]) assert.throws(() => store.edit(1, { takenOn }));
  assert.throws(() => store.edit(1, { memo: { place: '' } }));
  // a failed photo written up by a person can be searched
  store.again(1);
  store.fail(1);
  store.edit(1, { memo: memoOf('까미') });
  assert.equal(store.get(1).state, 'done');
});

test('지우면 파일 세 개와 목록에서 함께 사라진다', async t => {
  const { dir, store } = setup(t);
  const { bytes } = await put(store, '#111');
  await put(store, '#222');
  store.remove(1);
  assert.deepEqual(files(dir), ['large/2.jpg', 'original/2.jpg', 'thumb/2.jpg']);
  assert.deepEqual([store.all().map(p => p.id), store.get(1), store.idOf(sha(bytes))], [[2], null, null]);
  store.remove(1);
  store.remove(99);
  // a number is not used twice: an address or a view of the old photo must not show a new one
  assert.equal((await put(store, '#333')).id, 3);
  store.remove(3);
  assert.equal((await put(store, '#444')).id, 4);
});

test('지우다 만 파일은 다시 열 때 지운다', async t => {
  const { dir, open, store } = setup(t);
  await put(store);
  chmodSync(join(dir, 'large'), 0o500);
  assert.throws(() => store.remove(1));
  assert.deepEqual(store.all(), []);
  chmodSync(join(dir, 'large'), 0o700);
  store.close();
  open();
  assert.deepEqual(files(dir), []);
  assert.equal(existsSync(join(dir, 'photos.db')), true);
});

test('고양이는 번호가 있고, 대표 사진과 함께 다시 열어도 남는다', async t => {
  const { open, store } = setup(t);
  assert.deepEqual(store.cats(), []);
  const photo = await jpeg(448, 300);
  store.saveCats([{ ...NEW[0], photo }, NEW[1]]);
  store.close();
  const again = open();
  assert.deepEqual(again.cats(), [{ id: 1, ...NEW[0], photo }, { id: 2, ...NEW[1] }]);
});

test('대표 사진은 빼고 보내면 그대로, null이면 지운다', async t => {
  const { store } = setup(t);
  const photo = await jpeg(), other = await jpeg(32, 32);
  store.saveCats([{ ...NEW[0], photo }, NEW[1]]);
  const [a, b] = store.cats();
  const { photo: _, ...plain } = a;
  store.saveCats([{ ...plain, looks: '주황 줄무늬' }, b]);
  assert.deepEqual(store.cats()[0], { ...a, looks: '주황 줄무늬' });
  store.saveCats([{ ...plain, photo: other }, b]);
  assert.deepEqual(store.cats()[0].photo, other);
  store.saveCats([{ ...plain, photo: null }, b]);
  assert.equal('photo' in store.cats()[0], false);
  // left out of the list it is gone, and its number with it
  store.saveCats([b, { name: '콩이', nicknames: [], looks: '' }]);
  assert.deepEqual(store.cats().map(c => [c.id, c.name]), [[2, '까미'], [3, '콩이']]);
});

test('이름이 비었거나 겹치면 아무것도 바꾸지 않는다', async t => {
  const { store } = setup(t);
  store.saveCats(NEW);
  const before = store.cats(), [a, b] = before;
  for (const list of [[a, { ...b, name: '나비' }], [a, { ...b, name: ' ' }], [a, { ...b, name: '모름' }], [a, { ...b, id: 1 }], [{ ...a, photo: 'x.jpg' }, b]]) {
    assert.throws(() => store.saveCats(list));
    assert.deepEqual(store.cats(), before);
  }
});

test('이름을 바꾼 고양이의 사진은 새 이름으로 찾는다', async t => {
  const { open, store } = setup(t);
  store.saveCats(NEW);
  await put(store, '#111');
  await put(store, '#222');
  store.setMemo(1, memoOf('나비'));
  store.edit(2, { memo: memoOf('까미', '모름') });
  const [a, b] = store.cats();
  store.saveCats([{ ...a, name: '치즈' }, b]);
  store.close();
  const again = open();
  const found = name => search(again.all(), asked(name), '2027-01-01').ids;
  assert.deepEqual([found('치즈'), found('나비'), found('까미')], [[1], [], [2]]);
  // two cats that swap names keep their own photos
  again.saveCats([{ ...a, name: '까미' }, { ...b, name: '치즈' }]);
  assert.deepEqual([found('까미'), found('치즈')], [[1], [2]]);
  assert.deepEqual(again.get(2), { id: 2, takenOn: null, state: 'done', edited: true, memo: memoOf('치즈', '모름') });
});

test('분석하는 사이에 이름을 바꿔도 새 이름으로 저장한다', async t => {
  const { store } = setup(t);
  store.saveCats(NEW);
  await put(store);
  assert.equal(store.next(), 1);
  const [a, b] = store.cats(); // what the model is given
  store.saveCats([{ ...a, name: '치즈' }, b]);
  store.setMemo(1, memoOf(a.name, b.name));
  assert.deepEqual(store.get(1).memo, memoOf('치즈', '까미'));
});

test('메모를 기다리는 장수에는 다시 분석을 기다리는 것도 든다', async t => {
  const { store } = setup(t);
  const [a, b] = [await put(store), await put(store, '#123')];
  assert.equal(store.waiting(), 2);
  store.setMemo(a.id, memoOf());
  store.fail(b.id);
  assert.equal(store.waiting(), 0);
  store.again(a.id);
  store.again(b.id);
  assert.equal(store.waiting(), 2);
});

test('뒤로 미룬 사진은 다른 것이 없을 때 미룬 차례로 내준다', async t => {
  const { store } = setup(t);
  const ids = [];
  for (const c of ['#111', '#222', '#333']) ids.push((await put(store, c)).id);
  const [a, b, c] = ids, take = later => { const id = store.next(later); store.putBack(id); return id; };
  assert.equal(take([a]), b);
  assert.equal(take([c, a, b]), c);
  store.remove(c);
  assert.equal(take([c, b, a]), b);
});

test('내준 사진을 다시 시키면 답이 온 뒤에도 다시 분석한다', async t => {
  const { store } = setup(t);
  const { id } = await put(store);
  store.next();
  store.again(id);
  assert.equal(store.setMemo(id, memoOf()), true);
  assert.equal(store.get(id).state, 'done');
  assert.equal(store.next(), id);
  assert.equal(store.setMemo(id, memoOf()), true);
  assert.equal(store.next(), null);
  store.again(id);
  store.next();
  store.again(id);
  store.fail(id);
  assert.equal(store.next(), id, 'a failed one too');
  store.fail(id);
  assert.equal(store.next(), null);
});

test('버려진 답은 적었다고 하지 않는다', async t => {
  const { store } = setup(t);
  const { id } = await put(store);
  store.next();
  store.edit(id, { memo: memoOf() });
  store.again(id);
  assert.equal(store.setMemo(id, memoOf()), false);
  assert.equal(store.next(), null);
  store.remove(id);
  assert.equal(store.setMemo(id, memoOf()), false);
});

test('days: 날짜만, 아직 있는 사진만', t => {
  const dir = mkdtempSync(join(tmpdir(), 'photos-')), store = createStore(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = (n, takenOn) => store.add(Buffer.from([n]), { ext: 'jpg', takenOn, large: Buffer.from('l'), thumb: Buffer.from('t') }).id;
  const a = add(1, '2026-05-01'), b = add(2, null), c = add(3, null);
  store.remove(c);
  assert.deepEqual(store.days([b, c, a, 99]).sort((x, y) => x.id - y.id), [{ id: a, takenOn: '2026-05-01' }, { id: b, takenOn: null }]);
  assert.deepEqual(store.days([]), []);
});

test('사진을 적지 못하면 오류에 까닭의 코드가 남는다', t => {
  const dir = mkdtempSync(join(tmpdir(), 'code-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir);
  rmSync(join(dir, 'large'), { recursive: true });
  writeFileSync(join(dir, 'large'), 'x');
  const bytes = Buffer.from('made up');
  assert.throws(() => store.add(bytes, { ext: 'jpg', takenOn: null, large: bytes, thumb: bytes }), e => e.code === 'ENOTDIR' && /^photo not written: ENOTDIR$/.test(e.message));
  store.close();
});

test('isUnread: 기다리는 사진만 있고 메모는 하나도 없을 때', t => {
  const dir = mkdtempSync(join(tmpdir(), 'photos-')), store = createStore(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = n => store.add(Buffer.from([n]), { ext: 'jpg', takenOn: null, large: Buffer.from('l'), thumb: Buffer.from('t') }).id;
  const seen = [store.isUnread()], a = add(1), b = add(2);
  seen.push(store.isUnread());
  store.fail(a); seen.push(store.isUnread());
  store.fail(b); seen.push(store.isUnread()); // nothing is on its way any more
  store.again(a); store.setMemo(b, { cats: [], place: '', note: '' }); seen.push(store.isUnread());
  assert.deepEqual(seen, [false, true, true, false, false]);
});
