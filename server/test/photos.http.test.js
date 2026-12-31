import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createPhone } from '../phone.js';
import { createStore } from '../photos/store.js';
import { createPhotoHttp } from '../photos/http.js';
import { createAi } from '../photos/ai.js';
import { answerReader, createImaging } from '../photos/imaging.js';
import { openPhotos } from '../photos/setup.js';
import { serveStatic } from '../static.js';

const OWNER = 'who=owner', OTHER = 'who=other', SHARED = 'agent=shared', CUSTOMER = 'customer_id=x';
const sha = b => createHash('sha256').update(b).digest('hex');
const folder = t => { const d = mkdtempSync(join(tmpdir(), 'photos-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
// for the stand-in decoders: run as root, they are nobody, and must read their script and write their notes
const shared = t => { const d = folder(t); chmodSync(d, 0o777); return d; };
const picture = (color = '#a40', format = 'jpeg', width = 800, height = 600) =>
  sharp({ create: { width, height, channels: 3, background: color } }).withExif({ IFD2: { DateTimeOriginal: '2025:12-25 10:00:00' } })[format]().toBuffer();
const cat = (name, more = {}) => ({ name, nicknames: [], looks: '검은 털', ...more });
const memo = (name = '보리', more = {}) => ({ cats: [{ name, action: '잠', posture: '식빵', face: '눈 감음', note: '' }], place: '소파', note: '', ...more });

async function listen(t, handle, rest = (req, res) => { res.writeHead(299); res.end('other'); }) {
  const server = http.createServer(async (req, res) => { if (!await handle(req, res)) rest(req, res); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

// body: an object is sent as JSON, a buffer as it is
function asker(port) {
  return (method, path, { cookie = OWNER, body, headers = {}, same = true } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined || Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path, agent: false,
      headers: { ...cookie && { cookie }, ...same && { 'sec-fetch-site': 'same-origin' }, ...data && { 'content-length': data.length }, ...headers } });
    let got = false;
    req.on('response', res => {
      got = true;
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        let json; try { json = JSON.parse(bytes); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, bytes, body: json });
      });
    });
    req.on('error', e => { if (!got) setTimeout(() => { if (!got) reject(e); }, 500); });
    req.end(data);
  });
}

async function setup(t, { cats = true, free = 100e9, imaging, mayView, store: given } = {}) {
  const dir = folder(t);
  const store = given === undefined ? createStore(dir) : given;
  if (store && cats) store.saveCats([cat('보리'), cat('콩이')]);
  const pokes = [];
  const worker = { poke: () => pokes.push(1), state: () => ({ waiting: 2, working: false, aiDown: true, stuck: false }) };
  const page = join(dir, 'photos.html');
  writeFileSync(page, '<p>placeholder</p>');
  const disk = { free };
  const handle = createPhotoHttp({ store, worker, page, mayView, imaging: imaging ?? createImaging(), freeBytes: () => disk.free,
    isOwner: h => h === OWNER, known: h => h === OWNER || h === OTHER });
  const port = await listen(t, handle);
  const ask = asker(port);
  const upload = (bytes, o = {}) => ask('POST', `/photos/api/upload?sha=${o.sha ?? sha(bytes)}`, { body: bytes, ...o });
  return { ask, upload, store, port, pokes, disk, dir };
}

const REQUESTS = [
  ['GET', '/photos/api/list'], ['GET', '/photos/api/state'], ['PUT', '/photos/api/cats'], ['POST', '/photos/api/upload?sha=' + 'a'.repeat(64)],
  ['POST', '/photos/api/photo/1'], ['POST', '/photos/api/again/1'], ['DELETE', '/photos/api/photo/1'],
  ['GET', '/photos/media/1?size=thumb'], ['GET', '/photos/media/1?size=large&room=r1'], ['GET', '/photos/media/cat/1'],
];

test('주인이 아니면 모든 요청이 거절된다: 로그인 안 함, 공용 비밀번호, 다른 상담사, 고객', async t => {
  const { ask, store, pokes } = await setup(t);
  for (const [cookie, status] of [[null, 401], [SHARED, 401], [CUSTOMER, 401], [OTHER, 403]]) {
    for (const [method, path] of REQUESTS) {
      const r = await ask(method, path, { cookie, ...method !== 'GET' && { body: { cats: [] } } });
      assert.equal(r.status, status, `${cookie} ${method} ${path}`);
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    const page = await ask('GET', '/photos.html', { cookie });
    assert.equal(page.status, status === 401 ? 303 : 403, String(cookie));
    if (status === 401) assert.equal(page.headers.location, '/login.html?next=%2Fphotos.html');
    assert.doesNotMatch(page.bytes.toString(), /placeholder/);
  }
  assert.equal(store.cats().length, 2);
  assert.equal(pokes.length, 0);
});

test('주인은 관리 화면을 받고, 다른 곳의 틀에는 넣지 못한다', async t => {
  const { ask } = await setup(t);
  const r = await ask('GET', '/photos.html');
  assert.equal(r.status, 200);
  assert.match(r.bytes.toString(), /placeholder/);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal((await ask('GET', '/index.html')).status, 299); // not ours
});

test('static.js 는 photos.html 을 어떤 주소로도 주지 않는다', async t => {
  const web = join(folder(t), 'web');
  mkdirSync(web);
  writeFileSync(join(web, 'photos.html'), 'secret page');
  writeFileSync(join(web, 'ok.html'), 'ok');
  const ask = asker(await listen(t, async () => false, serveStatic(web)));
  assert.equal((await ask('GET', '/ok.html')).status, 200);
  for (const path of ['/photos.html', '/%70hotos.html', '/photos.html?x=1', '/photos.html/', '/x%2F..%2Fphotos.html', '/%2e%2e%2fweb%2fphotos.html', '/.%2Fphotos.html', '/photos.html%2F.']) {
    assert.doesNotMatch((await ask('GET', path)).bytes.toString(), /secret/, path);
  }
});

test('바꾸는 요청은 우리 화면에서 온 것만 받는다', async t => {
  const { ask, store, port } = await setup(t);
  const body = { cats: [] };
  for (const headers of [{}, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' },
    { origin: 'https://evil.example' }, { origin: 'null' }, { origin: `http://127.0.0.1:${port}` },
    { origin: `https://127.0.0.1:${port}`, 'sec-fetch-site': 'cross-site' }]) {
    for (const [method, path] of REQUESTS.filter(r => r[0] !== 'GET')) {
      assert.equal((await ask(method, path, { same: false, headers, body })).status, 403, `${method} ${path} ${JSON.stringify(headers)}`);
    }
  }
  assert.equal(store.cats().length, 2);
  assert.equal((await ask('PUT', '/photos/api/cats', { same: false, headers: { origin: `https://127.0.0.1:${port}` }, body })).status, 200);
});

test('PHOTO_OWNER가 비어 있으면 모두 404, 폴더도 만들지 않는다', async t => {
  const dir = join(folder(t), 'photos');
  for (const owner of ['', '   ', undefined]) {
    const photos = await openPhotos({ owner, dir, url: 'http://127.0.0.1:1', model: 'm', who: () => ({ id: 'x', name: '' }), busy: () => false, page: '/nowhere' });
    assert.equal(photos.stop, null);
    const ask = asker(await listen(t, photos.handle));
    for (const [method, path] of [...REQUESTS, ['GET', '/photos.html']]) assert.equal((await ask(method, path)).status, 404, path);
    assert.equal((await ask('GET', '/agent.html')).status, 299);
  }
  assert.equal(existsSync(dir), false);
});

// a phone.js of its own, as the server has
async function people(t) {
  const dir = folder(t);
  const make = () => createPhone({ file: join(dir, 'phone.json'), secret: 's', push: async () => 'ok' });
  const phone = make();
  const enter = async (p, name) => (await p.register(name, 'long password')).cookie.split(';')[0];
  return { dir, phone, make, enter };
}

test('주인은 그 이름의 첫 계정 하나다: 지우고 같은 이름으로 다시 만들어도 열리지 않는다', async t => {
  const { dir, phone, make, enter } = await people(t);
  const photoDir = join(folder(t), 'photos');
  let current = phone;
  const photos = await openPhotos({ owner: ' 주인 ', dir: photoDir, url: 'http://127.0.0.1:1', model: 'm', who: h => current.who('agent', h), busy: () => true, page: '/nowhere' });
  t.after(() => photos.stop());
  const ask = asker(await listen(t, photos.handle));
  const owner = await enter(phone, '주인'), other = await enter(phone, '남');
  assert.equal((await ask('GET', '/photos/api/list', { cookie: other })).status, 403);
  assert.equal((await ask('GET', '/photos/api/list', { cookie: owner })).status, 200);
  // the list of people is lost or the account taken out by hand, and someone else takes the name
  rmSync(join(dir, 'phone.json'));
  current = make();
  const impostor = await enter(current, '주인');
  assert.equal((await ask('GET', '/photos/api/list', { cookie: impostor })).status, 403);
  assert.equal((await ask('GET', '/photos/api/list', { cookie: owner })).status, 401);
});

test('폴더나 목록이 망가져도 서버는 뜨고, 사진만 503이며 한 줄만 남긴다', async t => {
  const { phone, enter } = await people(t);
  const owner = await enter(phone, '주인'), other = await enter(phone, '남');
  const base = folder(t);
  writeFileSync(join(base, 'file'), 'x');
  const broken = join(base, 'broken');
  createStore(broken).close();
  writeFileSync(join(broken, 'photos.db'), 'this is not a database, and is long enough to be read as one'.repeat(20));
  for (const dir of [join(base, 'file'), broken]) {
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    const photos = await openPhotos({ owner: '주인', dir, url: 'http://127.0.0.1:1', model: 'm', who: h => phone.who('agent', h), busy: () => false, page: '/nowhere' });
    t.mock.restoreAll();
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^photos unavailable: [A-Z_a-z]+$/);
    assert.equal(photos.stop, null);
    const ask = asker(await listen(t, photos.handle));
    for (const [method, path] of [...REQUESTS, ['GET', '/photos.html']]) {
      assert.equal((await ask(method, path, { cookie: owner, ...method !== 'GET' && { body: {} } })).status, 503, path);
      assert.notEqual((await ask(method, path, { cookie: other })).status, 503, path);
    }
    const page = await ask('GET', '/photos.html', { cookie: owner });
    assert.equal(page.headers['content-type'], 'text/plain; charset=utf-8');
    assert.match(page.bytes.toString(), /^사진 저장 폴더를 읽을 수 없어요/);
    assert.deepEqual((await ask('GET', '/photos/api/list', { cookie: owner })).body, { error: 'unavailable' });
  }
});

test('고양이를 등록하기 전에는 올릴 수 없다', async t => {
  const { upload } = await setup(t, { cats: false });
  const r = await upload(await picture());
  assert.equal(r.status, 409);
  assert.deepEqual(r.body, { error: 'no-cats' });
});

test('올린 사진은 저장되고 분석을 깨우며, 이미 있는 것은 다시 보내지 않아도 된다', async t => {
  const { ask, upload, store, pokes } = await setup(t);
  const bytes = await picture();
  const first = await upload(bytes);
  assert.deepEqual([first.status, first.body], [200, { id: 1, isNew: true }]);
  assert.equal(pokes.length, 1);
  assert.equal(store.get(1).takenOn, '2025-12-25');
  // known by the sha alone: nothing is sent
  const again = await ask('POST', `/photos/api/upload?sha=${sha(bytes)}`);
  assert.deepEqual([again.status, again.body], [200, { id: 1, isNew: false }]);
  // the sha is only a hint: what the bytes hash to is what counts
  assert.deepEqual((await upload(bytes, { sha: 'b'.repeat(64) })).body, { id: 1, isNew: false });
  const other = await picture('#04a');
  assert.deepEqual((await upload(other, { sha: 'b'.repeat(64) })).body, { id: 2, isNew: true });
  assert.equal(store.idOf(sha(other)), 2);
  assert.equal(store.idOf('b'.repeat(64)), null);
});

test('30MB가 넘으면 413, 이미지가 아니면 415, 남은 디스크가 5GB보다 적으면 507', async t => {
  const { upload, store, disk, port } = await setup(t);
  assert.equal((await upload(Buffer.alloc(30 * 1024 * 1024 + 1))).status, 413);
  // and with no length said at all
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/photos/api/upload', agent: false, headers: { cookie: OWNER, 'sec-fetch-site': 'same-origin' } });
    req.on('response', res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    for (let i = 0; i < 31; i++) req.write(Buffer.alloc(1024 * 1024));
    req.end();
  });
  assert.equal(chunked, 413);
  for (const bad of [Buffer.from('hello'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), (await picture()).subarray(0, 40)]) {
    const r = await upload(bad);
    assert.deepEqual([r.status, r.body], [415, { error: 'not-image' }]);
  }
  const empty = await upload(Buffer.alloc(0));
  assert.deepEqual([empty.status, empty.body], [400, { error: 'empty' }]);
  disk.free = 5 * 1024 ** 3 - 1;
  const full = await upload(await picture());
  assert.deepEqual([full.status, full.body], [507, { error: 'disk-full' }]);
  assert.equal(store.all().length, 0);
});

test('중간에 끊긴 올리기는 목록에 남지 않고, 한 번에 하나만 받는다', async t => {
  const { upload, store, port, pokes } = await setup(t);
  const bytes = await picture();
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/photos/api/upload', agent: false,
    headers: { cookie: OWNER, 'sec-fetch-site': 'same-origin', 'content-length': bytes.length } });
  req.on('error', () => {});
  req.write(bytes.subarray(0, bytes.length - 10));
  await new Promise(r => setTimeout(r, 200));
  const busy = await upload(await picture('#04a'));
  assert.deepEqual([busy.status, busy.body], [429, { error: 'busy' }]);
  req.destroy();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(store.all().length, 0);
  assert.equal(pokes.length, 0);
  assert.equal((await upload(bytes)).status, 200); // the place is free again
});

// stand-ins for the decoding child: the job comes on stdin to its end, the answer goes to fd 3 as a length, a header of
// that length and the bytes the header announces
const SPEAK = `import { writeFileSync, writeSync, readdirSync, readlinkSync } from 'node:fs';
import os from 'node:os';
const raw = (...parts) => { writeSync(3, Buffer.concat(parts.map(p => Buffer.from(p)))); setInterval(() => {}, 1000); };
const length = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const answer = (head, ...blobs) => { const h = JSON.stringify(head); raw(length(Buffer.byteLength(h)), h, ...blobs); };
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0]);
`;
const script = code => `${SPEAK}process.stdin.on('end', () => { ${code} }); process.stdin.resume();`;
function child(t, code, options = {}) {
  const file = join(shared(t), 'child.mjs');
  writeFileSync(file, script(code));
  const imaging = createImaging({ script: file, ...options });
  t.after(() => imaging.close());
  return imaging;
}
const alive = pid => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z'; } catch { return false; } };
const until = async check => { for (let i = 0; i < 100 && !check(); i++) await new Promise(r => setTimeout(r, 50)); return check(); };

test('푸는 프로세스가 죽거나 멈추거나 스스로 끝나거나 메모리를 다 써도 그 올리기만 503이고, 바로 다음은 된다', async t => {
  const pids = join(shared(t), 'pid');
  const note = `writeFileSync(${JSON.stringify(pids)}, String(process.pid));`;
  const bad = {
    killed: child(t, `${note} process.kill(process.pid, 'SIGKILL');`),
    crashed: child(t, `${note} process.abort();`),
    exits: child(t, `${note} process.exit(0);`),
    hangs: child(t, `${note} for (;;) {}`, { timeoutMs: 1500 }),
    // a loop no watch could get a word into: only a hard limit stops it
    memory: child(t, `${note} const a = []; for (;;) a.push(Buffer.alloc(64 * 1024 * 1024, 1));`, { maxData: 512 * 1024 * 1024 }),
    throws: child(t, `${note} throw new Error('boom');`),
  };
  const good = createImaging();
  let current;
  const { upload, store } = await setup(t, { imaging: { photo: b => current.photo(b) } });
  let n = 0;
  for (const [what, imaging] of Object.entries(bad)) {
    current = imaging;
    const bytes = await picture(`#${(++n).toString(16)}00`);
    const r = await upload(bytes);
    assert.deepEqual([r.status, r.body], [503, { error: 'too-heavy' }], what);
    assert.equal(alive(Number(readFileSync(pids, 'utf8'))), false, what);
    assert.equal(store.all().length, n - 1, what);
    current = good;
    assert.equal((await upload(bytes)).status, 200, what);
  }
});

test('푸는 프로세스가 엉뚱한 말을 해도 서버는 살고 그 올리기만 503이며, 바로 다음은 된다', async t => {
  const photo = `ext: 'jpg', takenOn: null, large: 4, thumb: 4`;
  const bad = {
    null: `answer(null)`,
    number: `answer(7)`,
    nothing: `answer({})`,
    garbage: `raw('garbage garbage garbage')`,
    'not json': `raw(length(5), 'hello')`,
    'huge header': `raw(length(0xffffffff), 'x')`,
    'huge size': `answer({ ${photo}, large: 1e12 }, jpeg)`,
    'negative size': `answer({ ${photo}, thumb: -1 }, jpeg)`,
    'text for size': `answer({ ${photo}, large: '4' }, jpeg, jpeg)`,
    'more than said': `answer({ ${photo} }, jpeg, jpeg, jpeg)`,
    'less than said': `answer({ ${photo} }, jpeg); process.exit(0)`,
    'not a picture': `answer({ ${photo} }, 'abcd', jpeg)`,
    'a path for a kind': `answer({ ${photo}, ext: '../x' }, jpeg, jpeg)`,
    'no such day': `answer({ ${photo}, takenOn: '2025-02-30' }, jpeg, jpeg)`,
    'no such failure': `answer({ failed: 'x' })`,
    'without end': `const b = Buffer.alloc(1 << 20); for (;;) writeSync(3, b)`,
  };
  const good = createImaging();
  let current;
  const { upload, store } = await setup(t, { imaging: { photo: b => current.photo(b) } });
  const ran = join(shared(t), 'ran');
  let n = 0;
  for (const [what, code] of Object.entries(bad)) {
    current = child(t, `writeFileSync(${JSON.stringify(ran)}, ${JSON.stringify(what)}); ${code}`, { timeoutMs: 10_000 });
    const bytes = await picture(`#${(++n * 13).toString(16).padStart(2, '0')}0000`);
    const r = await upload(bytes);
    assert.deepEqual([r.status, r.body], [503, { error: 'too-heavy' }], what);
    assert.equal(readFileSync(ran, 'utf8'), what);
    assert.equal(store.all().length, n - 1, what);
    current = good;
    assert.equal((await upload(bytes)).status, 200, what);
  }
});

// an answer as a child writes it
const told = (head, ...blobs) => {
  const json = Buffer.from(JSON.stringify(head)), length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([length, json, ...blobs]);
};
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 7, 8, 9]);

test('답은 어디서 끊겨 와도 같고, 읽는 쪽은 받은 조각을 붙들지 않는다', () => {
  const photo = told({ ext: 'jpg', takenOn: '2025-12-25', large: 6, thumb: 4 }, JPEG, JPEG.subarray(0, 4));
  const wanted = { image: { ext: 'jpg', takenOn: '2025-12-25', large: JPEG, thumb: JPEG.subarray(0, 4) } };
  for (const [bytes, reference, answer] of [[photo, false, wanted], [told({ reference: 6 }, JPEG), true, { image: JPEG }], [told({ failed: 'too heavy' }), false, { failed: 'too heavy' }]]) {
    for (let cut = 0; cut <= bytes.length; cut++) {
      const read = answerReader(reference);
      const first = read(Buffer.from(bytes.subarray(0, cut)));
      assert.deepEqual(first ?? read(Buffer.from(bytes.subarray(cut))), answer, `cut at ${cut}`);
    }
    // one byte at a time, and the piece is the sender's again as soon as it is read
    const read = answerReader(reference);
    let got = null;
    for (const byte of bytes) {
      const piece = Buffer.from([byte]);
      got = read(piece);
      piece[0] = 0;
    }
    assert.deepEqual(got, answer);
  }
});

test('한 바이트씩 수천 번 와도 들고 있는 것은 받은 만큼이고, 말한 크기를 미리 잡지 않는다', () => {
  const head = told({ ext: 'jpg', takenOn: null, large: 16 * 1024 ** 2, thumb: 4 * 1024 ** 2 });
  const read = answerReader(false);
  assert.equal(read(head), null);
  assert.ok(read.held() <= 4096, `${read.held()}`);
  const one = Buffer.from([1]);
  for (let i = 1; i <= 20_000; i++) {
    assert.equal(read(one), null);
    assert.ok(read.held() <= 2 * (head.length + i) + 4096, `${read.held()} after ${i}`);
  }
  // never more room than was announced
  const small = answerReader(true), said = told({ reference: 5000 });
  small(said);
  for (let i = 0; i < 4999; i++) small(one);
  assert.equal(small.held(), said.length + 5000);
  // and an answer longer than any can be is none
  assert.throws(() => answerReader(false)(Buffer.alloc(21 * 1024 ** 2)));
});

test('5천만 화소가 넘는 진짜 사진은 그렇다고 알려 준다', async t => {
  const { upload, ask, store } = await setup(t);
  const heic = readFileSync(new URL('./fixtures/too-many-pixels.heic', import.meta.url));
  for (const bytes of [await picture('#a40', 'jpeg', 8000, 7000), await picture('#a40', 'png', 8000, 7000), heic]) {
    const r = await upload(bytes);
    assert.deepEqual([r.status, r.body], [413, { error: 'too-many-pixels' }]);
  }
  const photo = (await picture('#a40', 'jpeg', 8000, 7000)).toString('base64');
  const r = await ask('PUT', '/photos/api/cats', { body: { cats: [cat('보리', { id: 1, photo }), cat('콩이', { id: 2 })] } });
  assert.deepEqual([r.status, r.body], [413, { error: 'too-many-pixels' }]);
  assert.equal(store.all().length, 0);
});

test('자리는 프로세스가 끝난 뒤에야 비고, 서버가 멈추면 같이 끝난다', async t => {
  const pids = join(shared(t), 'pid');
  const hang = child(t, `writeFileSync(${JSON.stringify(pids)}, String(process.pid)); for (;;) {}`);
  const { upload } = await setup(t, { imaging: hang });
  const first = upload(await picture());
  assert.ok(await until(() => existsSync(pids) && readFileSync(pids, 'utf8')));
  assert.equal((await upload(await picture('#04a'))).status, 429);
  const pid = Number(readFileSync(pids, 'utf8'));
  hang.close();
  assert.equal((await first).status, 503);
  assert.equal(alive(pid), false);
});

test('서버가 죽으면 멈춰 있던 프로세스도 남지 않는다', async t => {
  const dir = shared(t), pids = join(dir, 'pid'), stuck = join(dir, 'child.mjs'), parent = join(dir, 'parent.mjs');
  writeFileSync(stuck, script(`writeFileSync(${JSON.stringify(pids)}, String(process.pid)); for (;;) {}`));
  writeFileSync(parent, `import { createImaging } from ${JSON.stringify(new URL('../photos/imaging.js', import.meta.url).href)}; createImaging({ script: ${JSON.stringify(stuck)} }).photo(Buffer.from('x')).catch(() => {});`);
  const server = spawn(process.execPath, [parent], { stdio: 'ignore' });
  t.after(() => server.kill('SIGKILL'));
  assert.ok(await until(() => existsSync(pids) && readFileSync(pids, 'utf8')));
  const pid = Number(readFileSync(pids, 'utf8'));
  assert.equal(alive(pid), true);
  server.kill('SIGKILL');
  assert.ok(await until(() => !alive(pid)));
});

test('푸는 프로세스는 비밀도 열린 파일도 물려받지 않고, 낮은 순위로 돈다', async t => {
  const dir = folder(t), secret = join(dir, 'secret');
  writeFileSync(secret, 'x');
  const fd = openSync(secret, 'r');
  t.after(() => closeSync(fd));
  const before = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'not for the child';
  t.after(() => { if (before === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = before; });
  const spy = child(t, `const files = readdirSync('/proc/self/fd').map(n => { try { return readlinkSync('/proc/self/fd/' + n); } catch { return ''; } });
    const seen = Buffer.concat([jpeg, Buffer.from(JSON.stringify({ env: Object.keys(process.env), files, nice: os.getPriority(), uid: process.getuid() }))]);
    answer({ reference: seen.length }, seen);`);
  const seen = JSON.parse((await spy.reference(Buffer.from('x'))).subarray(4));
  assert.deepEqual(seen.env.filter(k => !['MALLOC_ARENA_MAX', 'PATH', 'UV_THREADPOOL_SIZE', 'VIPS_CONCURRENCY'].includes(k)), []);
  assert.ok(!seen.files.includes(secret));
  assert.equal(seen.nice, Math.min(19, os.getPriority() + 15));
  assert.equal(seen.uid, process.getuid() === 0 ? 65534 : process.getuid());
});

test('메모리가 모자라 못 푼 진짜 그림은 415가 아니라 503이다', async t => {
  // interlaced: the whole picture has to be in memory at once
  const big = await sharp({ create: { width: 7000, height: 7000, channels: 4, background: '#a408' } }).png({ progressive: true }).toBuffer();
  const tight = createImaging({ maxData: 330 * 1024 * 1024 });
  t.after(() => tight.close());
  await assert.rejects(tight.photo(big), { message: 'too heavy' });
  await assert.rejects(createImaging().photo(Buffer.from('hello')), { message: 'not an image' });
  // a tool that is not there: it did not start
  for (const have of [[], ['prlimit'], ['prlimit', 'nice']]) {
    const tools = folder(t);
    for (const name of have) symlinkSync(`/usr/bin/${name}`, join(tools, name));
    await assert.rejects(createImaging({ tools: `${tools}/` }).photo(big), { message: 'busy' }, `${have}`);
  }
});

test('사진은 no-store로 보내고 원본은 주지 않는다', async t => {
  const { ask, upload, dir } = await setup(t);
  await upload(await picture('#a40', 'jpeg', 3000, 2000));
  for (const [size, width] of [['thumb', 400], ['large', 1600]]) {
    const r = await ask('GET', `/photos/media/1?size=${size}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'image/jpeg');
    assert.equal(r.headers['cache-control'], 'private, no-store');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin');
    const meta = await sharp(r.bytes).metadata();
    assert.equal(meta.width, width);
    assert.equal(meta.exif, undefined);
    assert.deepEqual(r.bytes, readFileSync(join(dir, size, '1.jpg')));
  }
  for (const path of ['/photos/media/1', '/photos/media/1?size=original', '/photos/media/1?size=../original', '/photos/media/2?size=thumb', '/photos/media/01x?size=thumb', '/photos/media/original/1.jpg', '/photos/api/original/1']) {
    assert.equal((await ask('GET', path)).status, 404, path);
  }
});

test('주인이 아니면 mayView가 허락한 방의 사진만 본다', async t => {
  const asked = [];
  const { ask, upload } = await setup(t, { mayView: (room, cookie, id) => { asked.push([room, cookie, id]); return room === 'r1' && id === 1; } });
  await upload(await picture());
  assert.equal((await ask('GET', '/photos/media/1?size=large&room=r1', { cookie: CUSTOMER })).status, 200);
  assert.deepEqual(asked, [['r1', CUSTOMER, 1]]);
  assert.equal((await ask('GET', '/photos/media/1?size=large&room=r2', { cookie: CUSTOMER })).status, 401);
  assert.equal((await ask('GET', '/photos/media/2?size=large&room=r1', { cookie: CUSTOMER })).status, 401);
  assert.equal((await ask('GET', '/photos/media/1?size=large', { cookie: CUSTOMER })).status, 401);
  assert.equal((await ask('GET', '/photos/media/cat/1?room=r1', { cookie: CUSTOMER })).status, 401);
});

test('목록에는 고양이, 사진, 분석 상태, 고를 말이 있고 사진 파일 이름은 없다', async t => {
  const { ask, upload } = await setup(t);
  await upload(await picture());
  const { body } = await ask('GET', '/photos/api/list');
  assert.deepEqual(body.cats, [{ id: 1, name: '보리', nicknames: [], looks: '검은 털', hasPhoto: false }, { id: 2, name: '콩이', nicknames: [], looks: '검은 털', hasPhoto: false }]);
  assert.deepEqual(body.photos, [{ id: 1, takenOn: '2025-12-25', state: 'waiting', edited: false, memo: null }]);
  assert.deepEqual(body.state, { waiting: 2, working: false, aiDown: true, stuck: false });
  assert.ok(body.actions.includes('하품') && body.postures.includes('식빵'));
});

test('고양이 저장: 모양과 길이를 보고, 이름과 별명은 서로 달라야 한다', async t => {
  const { ask, store, pokes } = await setup(t, { cats: false });
  const put = body => ask('PUT', '/photos/api/cats', { body });
  const bad = [
    '{', 'null', [], {}, { cats: {} }, { cats: [null] }, { cats: Array.from({ length: 11 }, (_, i) => cat(`c${i}`)) },
    { cats: [cat('')] }, { cats: [cat('   ')] }, { cats: [cat('가'.repeat(21))] }, { cats: [cat('모름')] }, { cats: [cat(5)] }, { cats: [cat('a\nb')] },
    { cats: [{ name: 'a', looks: '' }] }, { cats: [{ name: 'a', nicknames: [] }] }, { cats: [cat('a', { nicknames: 'x' })] },
    { cats: [cat('a', { nicknames: [''] })] }, { cats: [cat('a', { nicknames: ['가'.repeat(21)] })] }, { cats: [cat('a', { nicknames: ['1', '2', '3', '4', '5', '6'] })] },
    { cats: [cat('a', { looks: '가'.repeat(201) })] }, { cats: [cat('a', { looks: 1 })] }, { cats: [cat('a', { extra: 1 })] },
    { cats: [cat('a', { id: '1' })] }, { cats: [cat('a', { id: null })] }, { cats: [cat('a', { id: 99 })] },
    { cats: [cat('a'), cat('a')] }, { cats: [cat('a'), cat(' A ')] }, { cats: [cat('a'), cat('b', { nicknames: ['a'] })] },
    { cats: [cat('a', { nicknames: ['x'] }), cat('b', { nicknames: ['x'] })] }, { cats: [cat('a', { nicknames: ['모름'] })] },
    { cats: [cat('a', { photo: 5 })] }, { cats: [cat('a', { photo: 'not base64!' })] }, { cats: [cat('a', { photo: '' })] },
  ];
  for (const body of bad) assert.equal((await put(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal(store.cats().length, 0);
  assert.equal(pokes.length, 0);

  const ok = await put({ cats: [cat(' 보리 ', { nicknames: [' 보 '] }), cat('콩이')] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.cats.map(c => [c.id, c.name, c.nicknames]), [[1, '보리', ['보']], [2, '콩이', []]]);
  assert.equal(pokes.length, 1);
  // cats exist: a list without ids, or with an unknown one, would drop them
  assert.equal((await put({ cats: [cat('새')] })).status, 400);
  assert.equal((await put({ cats: [cat('보리', { id: 1 }), cat('새', { id: 7 })] })).status, 400);
  assert.equal((await put({ cats: [cat('보리', { id: 1 }), cat('새', { id: 1 })] })).status, 400);
  assert.equal(store.cats().length, 2);
});

test('대표 사진은 448px 이하의 정보 없는 JPEG이 되고, 주인만 받는다', async t => {
  const { ask, store } = await setup(t);
  const put = (photo, more) => ask('PUT', '/photos/api/cats', { body: { cats: [cat('보리', { id: 1, ...photo !== undefined && { photo } }), cat('콩이', { id: 2, ...more })] } });
  for (const format of ['jpeg', 'png', 'webp']) {
    const r = await put((await picture('#123', format, 1200, 900)).toString('base64'));
    assert.equal(r.status, 200, format);
    assert.deepEqual(r.body.cats.map(c => c.hasPhoto), [true, false]);
    const got = await ask('GET', '/photos/media/cat/1');
    assert.equal(got.headers['cache-control'], 'private, no-store');
    const meta = await sharp(got.bytes).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], ['jpeg', 448, 336, undefined]);
  }
  const kept = store.cats()[0].photo;
  assert.equal((await put(undefined)).status, 200);
  assert.deepEqual(store.cats()[0].photo, kept);
  for (const bad of [Buffer.from('GIF89a'), Buffer.from('nothing')]) assert.equal((await put(bad.toString('base64'))).status, 415);
  const heic = readFileSync(new URL('./fixtures/plain.heic', import.meta.url));
  assert.equal((await put(heic.toString('base64'))).status, 415);
  assert.deepEqual(store.cats()[0].photo, kept);
  assert.equal((await put(null)).status, 200);
  assert.equal((await ask('GET', '/photos/media/cat/1')).status, 404);
});

test('메모와 날짜 고치기: 정해 둔 말과 등록한 이름만 받는다', async t => {
  const { ask, upload, store, pokes } = await setup(t);
  await upload(await picture());
  const edit = (body, id = 1) => ask('POST', `/photos/api/photo/${id}`, { body });
  const one = memo().cats[0];
  const bad = [
    {}, [], '{', { memo: null }, { memo: {} }, { memo: memo('다른 이름') }, { memo: memo('보리', { place: 'x'.repeat(201) }) }, { memo: memo('보리', { note: 3 }) },
    { memo: { ...memo(), extra: 1 } }, { memo: { ...memo(), cats: Array(11).fill(one) } }, { memo: { ...memo(), cats: [{ ...one, action: '춤' }] } },
    { memo: { ...memo(), cats: [{ ...one, posture: '춤' }] } }, { memo: { ...memo(), cats: [{ ...one, face: 'x'.repeat(201) }] } },
    { memo: { ...memo(), cats: [{ ...one, coat: 'x' }] } }, { memo: { ...memo(), cats: [null] } },
    { takenOn: '2025-02-30' }, { takenOn: 'yesterday' }, { takenOn: 5 }, { takenOn: '2025-01-01', other: 1 },
  ];
  for (const body of bad) assert.equal((await edit(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal(store.get(1).edited, false);
  assert.equal((await edit({ takenOn: '2025-01-01' }, 9)).status, 404);
  assert.equal((await edit('x'.repeat(70_000))).status, 413);

  const dated = await edit({ takenOn: null });
  assert.deepEqual([dated.status, dated.body.photo.takenOn, dated.body.photo.edited], [200, null, false]);
  const wanted = memo('모름', { note: '두 줄\n메모' });
  const done = await edit({ memo: wanted, takenOn: '2024-12-24' });
  assert.deepEqual(done.body.photo, { id: 1, takenOn: '2024-12-24', state: 'done', edited: true, memo: wanted });
  assert.ok(pokes.length >= 2);
});

test('다시 분석과 지우기', async t => {
  const { ask, upload, store, pokes, dir } = await setup(t);
  await upload(await picture());
  store.setMemo(1, memo());
  pokes.length = 0;
  assert.equal((await ask('POST', '/photos/api/again/1')).status, 200);
  assert.equal(store.waiting(), 1);
  assert.equal(pokes.length, 1);
  await ask('POST', '/photos/api/photo/1', { body: { memo: memo() } });
  const edited = await ask('POST', '/photos/api/again/1');
  assert.deepEqual([edited.status, edited.body], [409, { error: 'edited' }]);
  assert.equal((await ask('POST', '/photos/api/again/9')).status, 404);
  assert.equal((await ask('DELETE', '/photos/api/photo/9')).status, 404);
  assert.equal((await ask('DELETE', '/photos/api/photo/1')).status, 200);
  assert.equal(store.all().length, 0);
  assert.equal(existsSync(join(dir, 'original', '1.jpg')), false);
  assert.equal((await ask('GET', '/photos/api/upload')).status, 404);
});

test('목록이 오류를 내면 503이고, 적는 것은 코드뿐이다', async t => {
  const fail = () => { throw Object.assign(new Error('the memo of 보리'), { code: 'SQLITE_CORRUPT' }); };
  const { ask } = await setup(t, { store: { cats: fail, all: fail, get: fail }, cats: false });
  const lines = [];
  t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
  assert.equal((await ask('GET', '/photos/api/list')).status, 503);
  assert.deepEqual(lines, ['photos request failed SQLITE_CORRUPT']);
});

test('돌아가는 중에 사진 폴더가 망가지면 주인에게는 503과 코드 한 줄, 남에게는 그대로 403', async t => {
  const { phone, enter } = await people(t);
  const owner = await enter(phone, '주인'), other = await enter(phone, '남');
  const ruin = {
    // the file is there and cannot be read
    EISDIR: dir => { rmSync(join(dir, 'owner'), { force: true }); mkdirSync(join(dir, 'owner')); },
    // there is none and it cannot be written
    ENOTDIR: dir => { rmSync(dir, { recursive: true }); writeFileSync(dir, 'x'); },
    EEMPTY: dir => writeFileSync(join(dir, 'owner'), ''),
  };
  for (const [code, break_] of Object.entries(ruin)) {
    const dir = join(folder(t), 'photos');
    const photos = await openPhotos({ owner: '주인', dir, url: 'http://127.0.0.1:1', model: 'm', who: h => phone.who('agent', h), busy: () => true, page: '/nowhere' });
    t.after(() => { try { photos.stop(); } catch { /* the folder is gone */ } });
    const ask = asker(await listen(t, photos.handle));
    if (code === 'EISDIR') assert.equal((await ask('GET', '/photos/api/list', { cookie: owner })).status, 200);
    break_(dir);
    const lines = [];
    t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
    const mine = await ask('GET', '/photos/api/list', { cookie: owner });
    const theirs = await ask('GET', '/photos/api/list', { cookie: other });
    t.mock.restoreAll();
    assert.match((await ask('GET', '/photos.html', { cookie: owner })).bytes.toString(), /^사진 저장 폴더를/, code);
    assert.deepEqual([mine.status, theirs.status], [503, 403], code);
    assert.deepEqual(lines, [`photos request failed ${code}`]);
  }
});

test('주인 파일은 통째로 쓰이고, 이름은 풀어쓴 한글이어도 같다', async t => {
  const { phone, enter } = await people(t);
  const owner = await enter(phone, '주인'.normalize('NFD'));
  const dir = join(folder(t), 'photos');
  const photos = await openPhotos({ owner: '주인'.normalize('NFC'), dir, url: 'http://127.0.0.1:1', model: 'm', who: h => phone.who('agent', h), busy: () => true, page: '/nowhere' });
  t.after(() => photos.stop());
  const ask = asker(await listen(t, photos.handle));
  assert.equal((await ask('GET', '/photos/api/list', { cookie: owner })).status, 200);
  assert.equal(readFileSync(join(dir, 'owner'), 'utf8'), phone.who('agent', owner).id);
  assert.deepEqual(readdirSync(dir).filter(f => f.startsWith('owner')), ['owner']);
});

test('보통 메모는 받는다: 이어 붙인 이모지와 여러 줄, 윈도 줄바꿈', async t => {
  const { ask, upload, store } = await setup(t, { cats: false });
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u2764\uFE0F';
  const put = await ask('PUT', '/photos/api/cats', { body: { cats: [cat('보리', { looks: `검은 털\r\n${family}` })] } });
  assert.equal(put.status, 200);
  assert.equal(put.body.cats[0].looks, `검은 털\n${family}`);
  await upload(await picture());
  const sent = { cats: [{ name: '보리', action: '잠', posture: '식빵', face: family, note: '가\r\n나\r다' }], place: family, note: family };
  const r = await ask('POST', '/photos/api/photo/1', { body: { memo: sent } });
  assert.equal(r.status, 200);
  assert.deepEqual(store.get(1).memo, { ...sent, cats: [{ ...sent.cats[0], note: '가\n나\n다' }] });
  // names stay strict, and control characters are still no text
  assert.equal((await ask('PUT', '/photos/api/cats', { body: { cats: [cat('보\u200D리', { id: 1 })] } })).status, 400);
  for (const note of ['a\u0000b', 'a\u202Eb', 'a\uD800b']) assert.equal((await ask('POST', '/photos/api/photo/1', { body: { memo: { ...sent, note } } })).status, 400);
});

test('AI가 쓴 메모는 목록에서 받은 그대로 다시 저장된다, 고양이를 지운 뒤에도', async t => {
  const { ask, upload, store } = await setup(t);
  await upload(await picture());
  const said = { count: 1, cats: [{ coat: '', name: '보리', body: '', action: '잠', posture: '식빵', face: `눈\u0000 감음\u202E\r\n${'가'.repeat(190)}\u{1F63A}\u{1F63A}\u{1F63A}\u{1F63A}\u{1F63A}`, note: '  a\rb\u200D  ' }], place: 'so\u0007fa', note: `${'x'.repeat(199)}\u{1F63A}` };
  const ai = createAi({ url: 'http://model', model: 'm', fetch: async () => ({ ok: true, json: async () => ({ message: { content: JSON.stringify(said) } }) }) });
  store.setMemo(1, await ai.describe(Buffer.from('jpeg'), store.cats()));
  const back = async () => (await ask('GET', '/photos/api/list')).body.photos[0].memo;
  const saveBack = async memo => ask('POST', '/photos/api/photo/1', { body: { memo } });
  const first = await back();
  assert.equal(first.cats[0].note, 'a\nb\u200D');
  assert.equal(first.place, 'sofa');
  assert.equal(first.note, 'x'.repeat(199));
  assert.equal((await saveBack(first)).status, 200);
  assert.deepEqual(await back(), first);
  // 보리 is removed: the photo's memo still has the name, another photo's may not take it
  assert.equal((await ask('PUT', '/photos/api/cats', { body: { cats: [cat('콩이', { id: 2 })] } })).status, 200);
  assert.equal((await saveBack(first)).status, 200);
  assert.deepEqual(await back(), first);
  await upload(await picture('#04a'));
  assert.equal((await ask('POST', '/photos/api/photo/2', { body: { memo: first } })).status, 400);
});

test('상태는 목록 없이 수와 고양이만 주고, 목록이 바뀔 때만 rev가 바뀐다', async t => {
  const { ask, upload, store } = await setup(t);
  const state = async () => (await ask('GET', '/photos/api/state')).body;
  const rev = async () => (await ask('GET', '/photos/api/list')).body.rev;
  const first = await state();
  assert.deepEqual(first, { waiting: 2, working: false, aiDown: true, stuck: false, total: 0, failed: 0, rev: await rev(),
    cats: [{ id: 1, name: '보리', nicknames: [], looks: '검은 털', hasPhoto: false }, { id: 2, name: '콩이', nicknames: [], looks: '검은 털', hasPhoto: false }] });
  assert.equal((await state()).rev, first.rev);
  await upload(await picture());
  const seen = [first.rev, (await state()).rev];
  store.setMemo(1, memo()); seen.push((await state()).rev);
  store.edit(1, { takenOn: null }); seen.push((await state()).rev);
  store.saveCats([]); seen.push((await state()).rev);
  store.remove(1); seen.push((await state()).rev);
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual([(await state()).total, (await state()).failed], [0, 0]);
});

test('상태의 rev는 서버를 다시 켠 뒤의 것과 겹치지 않는다', async t => {
  const dir = folder(t);
  const revOf = () => { const s = createStore(dir), rev = s.rev(); s.close(); return rev; };
  assert.notEqual(revOf(), revOf());
});

test('고양이 저장: 아는 번호가 저장된 것과 다르면 409이고 아무것도 지우지 않는다', async t => {
  const { ask, store } = await setup(t);
  const put = body => ask('PUT', '/photos/api/cats', { body });
  // the page of a device that has not seen 콩이
  const stale = await put({ cats: [cat('보리', { id: 1 })], known: [1] });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'cats-changed');
  assert.equal(store.cats().length, 2);
  assert.equal((await put({ cats: [cat('새')], known: [] })).status, 409);
  for (const known of [1, ['1'], [0], null]) assert.equal((await put({ cats: [cat('보리', { id: 1 })], known })).status, 400, JSON.stringify(known));
  assert.equal((await put({ cats: [cat('보리', { id: 1 })], known: [2, 1] })).status, 200);
  assert.equal(store.cats().length, 1);
});
