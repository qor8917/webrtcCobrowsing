import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createAuth } from '../auth.js';
import { openPhotos } from '../photos/setup.js';
import { createWorker } from '../photos/worker.js';
import { createRooms } from '../rooms.js';
import { createPhotoView } from '../photos/view.js';
import { labelOf, todayInSeoul } from '../photos/when.js';

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const conn = (more = {}) => ({ isAgent: true, isOwner: true, guest: undefined, sent: [], send(s) { this.sent.push(JSON.parse(s)); }, close() { this.closed = true; }, ...more });
const customer = (guest = 'g1') => conn({ isAgent: false, isOwner: false, guest });
const photosOf = c => c.sent.filter(m => m.type.startsWith('photo-'));
const last = c => photosOf(c).at(-1);
const cat = (name, action = '하품', posture = '앉음') => ({ name, action, posture, face: '', note: '' });
const photo = (id, more = {}) => ({ id, takenOn: null, state: 'done', edited: false, memo: { cats: [cat('나비')], place: '', note: '' }, ...more });
const query = (more = {}) => ({ cats: ['나비'], actions: ['하품'], postures: [], words: [], when: null, ...more });
const when = more => ({ year: null, month: null, day: null, season: null, event: null, rel: null, ...more });

const janus = () => {
  let h = 0;
  return { trickled: 0, listeners: new Map(), async attach() { return ++h; }, async detach() {}, async trickle() { this.trickled++; }, on(handle, fn) { this.listeners.set(handle, fn); },
    async message() { return { data: {}, jsep: { type: 'answer', sdp: '' } }; } };
};

// answers: 'at once' gives the query set in `s.query`; otherwise the test settles s.asked[n]
function setup({ photos = 3, waitMs, waits = false } = {}) {
  const list = Array.from({ length: photos }, (_, i) => photo(i + 1));
  const s = { list, asked: [], warmed: 0, reads: 0, searches: 0, query: query(), waits, warm: async () => {}, idle: async () => {}, clock: Date.now() };
  const store = { all: () => { s.searches++; return structuredClone(s.list); }, get: id => s.list.find(p => p.id === id) ?? null, cats: () => [{ id: 1, name: '나비', nicknames: [] }], isEmpty: () => !s.list.length, isUnread: () => s.list.some(p => p.state === 'waiting') && !s.list.some(p => p.memo),
    days: ids => { s.reads++; if (s.broken) throw new Error('disk'); return s.list.filter(p => ids.includes(p.id)).map(p => ({ id: p.id, takenOn: p.takenOn })); } };
  const ai = {
    warm() { s.warmed++; return s.warm(); },
    understand(text, cats, { signal } = {}) { const d = deferred(); s.asked.push({ text, signal, ...d }); if (!s.waits) d.resolve(s.query); return d.promise; },
  };
  s.view = createPhotoView({ now: () => s.clock, ...waitMs && { waitMs } });
  s.view.open({ store, ai, idle: () => s.idle() });
  s.janus = janus();
  s.rooms = createRooms({ janus: s.janus, ctrlHandle: 1, docker: { async removeContainer() {} }, pool: { take: async () => ({ id: 'c1', conn: conn() }) }, photos: s.view });
  s.say = (c, m) => s.rooms.onClientMessage(c, m);
  s.join = (c, role, room = 'r1', more = {}) => s.say(c, { type: 'join', room, role, ...more });
  s.ask = async (c, text = '나비 하품') => { await s.say(c, { type: 'photo-ask', text }); await settle(); };
  return s;
}
async function call(options) {
  const s = setup(options), a = conn(), c = customer();
  await s.join(a, 'agent');
  await s.join(c, 'customer');
  await settle();
  return { s, a, c };
}

test('주인이 상담사인 방에만 photo-ready가 간다', async () => {
  const { a, c, s } = await call();
  for (const x of [a, c]) assert.ok(x.sent.some(m => m.type === 'photo-ready'));
  const other = conn({ isOwner: false }), guest = customer('g2');
  await s.join(other, 'agent', 'r2'); await s.join(guest, 'customer', 'r2');
  await s.ask(other); await s.ask(guest);
  assert.deepEqual([...photosOf(other), ...photosOf(guest)], []);
  assert.equal(s.asked.length, 0);
});

test('혼자 있는 주인에게는 아직 없고, 상대가 들어오면 모델을 미리 부른다', async () => {
  const s = setup(), a = conn(), c = customer();
  await s.join(a, 'agent'); await s.ask(a);
  assert.deepEqual([photosOf(a), s.warmed], [[], 0]);
  await s.join(c, 'customer'); await settle();
  assert.equal(photosOf(a)[0].type, 'photo-ready');
  assert.equal(s.warmed, 1);
});

test('사진 기능이 없거나 열리지 않았으면 방은 전과 같다', async () => {
  for (const photos of [null, createPhotoView()]) {
    const rooms = createRooms({ janus: {}, ctrlHandle: 1, docker: {}, pool: {}, photos }), a = conn(), c = customer();
    await rooms.onClientMessage(a, { type: 'join', room: 'r', role: 'agent' });
    await rooms.onClientMessage(c, { type: 'join', room: 'r', role: 'customer' });
    await rooms.onClientMessage(c, { type: 'photo-ask', text: 'x' });
    assert.deepEqual(c.sent, [{ type: 'joined', role: 'customer', peerPresent: true, published: false }]);
    assert.equal(rooms.mayView('r', 'g1', 1), false);
  }
});

test('누가 물어도 두 사람이 같은 결과를 받는다', async () => {
  const { s, a, c } = await call();
  s.list[1].takenOn = '2025-12-25';
  for (const who of [a, c]) {
    a.sent = []; c.sent = [];
    await s.ask(who);
    assert.deepEqual(a.sent, c.sent);
    assert.deepEqual(a.sent, [{ type: 'photo-busy' }, { type: 'photo-result', exact: true, more: false, open: null,
      chips: [{ key: 'cats:나비', label: '나비' }, { key: 'actions:하품', label: '하품' }],
      items: [{ id: 2, takenOn: '2025-12-25' }, { id: 3, takenOn: null }, { id: 1, takenOn: null }] }]);
  }
});

test('12장씩 주고 photo-more로 더 준다', async () => {
  const { s, a, c } = await call({ photos: 30 });
  await s.ask(c);
  const seen = [last(a)];
  for (const who of [a, c]) { await s.say(who, { type: 'photo-more' }); seen.push(last(a)); }
  assert.deepEqual(seen.map(m => [m.items.length, m.more]), [[12, true], [24, true], [30, false]]);
  const n = a.sent.length;
  await s.say(a, { type: 'photo-more' });
  assert.equal(a.sent.length, n);
});

test('조건을 빼면 AI를 다시 부르지 않고 찾는다', async () => {
  const { s, a, c } = await call();
  s.list[0].memo.cats = [cat('까미', '잠')];
  s.query = query({ postures: ['앉음'], words: ['소파'], when: when({ year: 'last', event: 'christmas' }) });
  await s.ask(a);
  const label = labelOf(s.query.when, todayInSeoul(s.clock));
  assert.deepEqual(last(a).chips.map(x => x.label), ['나비', '하품', '앉음', '소파', label]);
  await s.say(c, { type: 'photo-drop', key: 'when' }); await settle();
  assert.deepEqual([last(a).exact, last(a).items.map(i => i.id)], [false, [3, 2]]);
  await s.say(a, { type: 'photo-drop', key: 'words:소파' }); await settle();
  assert.equal(last(c).exact, true);
  const n = a.sent.length;
  await s.say(a, { type: 'photo-drop', key: 'words:소파' }); // both pressed the same one
  await settle();
  assert.equal(a.sent.length, n);
  for (const key of ['cats:나비', 'postures:앉음', 'actions:하품']) await s.say(a, { type: 'photo-drop', key });
  await settle();
  assert.deepEqual([last(c).chips, last(c).items.map(i => i.id)], [[], [3, 2, 1]], 'nothing asked for: all of them');
  assert.equal(s.asked.length, 1);
});

test('찾는 중에 온 질문은 busy: 물은 사람에게만', async () => {
  const { s, a, c } = await call({ waits: true });
  await s.ask(a); await s.ask(c, '다른 질문');
  assert.deepEqual([last(c), last(a)], [{ type: 'photo-error', reason: 'busy' }, { type: 'photo-busy' }]);
  s.asked[0].resolve(query()); await settle();
  assert.deepEqual([last(a).type, s.asked.length], ['photo-result', 1]);
});

test('찾는 동안에도 앞의 결과를 넘겨 보고, 찾는 중이라는 말은 남는다', async () => {
  const { s, a, c } = await call();
  await s.ask(a);
  s.waits = true;
  await s.ask(a, '둘째');
  await s.say(c, { type: 'photo-open', id: 2 });
  assert.deepEqual(photosOf(a).slice(-2).map(m => [m.type, m.open]), [['photo-result', 2], ['photo-busy', undefined]]);
  s.asked[1].resolve(query({ actions: [] })); await settle();
  assert.deepEqual([last(c).open, last(c).chips.length], [null, 1]);
});

test('찾는 사이 통화가 끝나거나 공유가 시작되면 늦은 결과를 버린다', async () => {
  const ends = [
    (s, a) => s.say(a, { type: 'leave' }), (s, a, c) => s.say(c, { type: 'leave' }), s => s.rooms.hangUp('r1', 'customer'),
    (s, a) => s.say(a, { type: 'share-start' }), (s, a, c) => s.say(c, { type: 'screen', on: true }), (s, a) => s.say(a, { type: 'photo-close' }),
  ];
  for (const end of ends) {
    const { s, a, c } = await call({ waits: true });
    await s.ask(a);
    await end(s, a, c); await settle();
    const n = a.sent.length + c.sent.length;
    s.asked[0].resolve(query()); await settle();
    assert.equal(a.sent.length + c.sent.length, n, String(end));
    assert.equal(s.rooms.mayView('r1', 'g1', 1), false);
  }
});

test('닫고 바로 다시 물으면 앞 답이 아니라 새 답이 나오고, 모델에는 하나씩 간다', async () => {
  const { s, a } = await call({ waits: true });
  await s.ask(a, '하나');
  for (const text of ['둘', '셋']) { await s.say(a, { type: 'photo-close' }); await s.ask(a, text); }
  assert.deepEqual(s.asked.map(x => [x.text, x.signal.aborted]), [['하나', true], ['둘', true], ['셋', false]], 'the model is told to stop');
  s.asked[0].resolve(query()); await settle();
  assert.equal(last(a).type, 'photo-busy');
  s.asked[2].resolve(query({ actions: [] })); await settle();
  assert.equal(last(a).chips.length, 1);
});

test('공유 중에는 sharing, 사진을 보다가 공유를 시작하면 photo-closed', async () => {
  const jsep = { type: 'offer', sdp: '' };
  for (const start of [{ type: 'share-start' }, { type: 'screen', on: true }, { type: 'screen-publish', jsep }]) {
    const { s, a, c } = await call();
    await s.ask(a);
    assert.equal(s.rooms.mayView('r1', 'g1', 1), true);
    const started = s.say(c, start);
    assert.equal(s.rooms.mayView('r1', 'g1', 1), false, 'at once');
    await started; await settle();
    for (const x of [a, c]) assert.equal(photosOf(x).filter(m => m.type === 'photo-closed').length, x === c ? 2 : 1, start.type); // one of them came with joining
    if (start.type === 'screen-publish') { for (const fn of s.janus.listeners.values()) fn({ janus: 'webrtcup' }); await settle(); }
    const n = photosOf(a).length;
    await s.ask(c);
    assert.deepEqual([last(c), photosOf(a).length, s.asked.length], [{ type: 'photo-error', reason: 'sharing' }, n, 1], start.type);
  }
});

test('다시 접속하면 보던 결과와 크게 보던 사진을 받는다', async () => {
  const { s, a, c } = await call({ photos: 15 });
  await s.ask(a);
  await s.say(a, { type: 'photo-more' });
  await s.say(c, { type: 'photo-open', id: 2 });
  const shown = last(a);
  assert.equal(shown.open, 2);
  for (const resume of [true, false]) { // the line, then the page loaded again
    const before = s.rooms, c2 = customer(), a2 = conn();
    await before.onClientClose(s.c ?? c);
    assert.equal(before.mayView('r1', 'g1', 2), false, 'not while they are away');
    await s.join(c2, 'customer', 'r1', { resume });
    assert.deepEqual(photosOf(c2).map(m => m.type), ['photo-ready', 'photo-result']);
    assert.deepEqual(last(c2), shown);
    assert.equal(before.mayView('r1', 'g1', 2), true);
    await before.onClientClose(s.a ?? a);
    await s.join(a2, 'agent', 'r1', { resume });
    assert.deepEqual(last(a2), shown);
    s.a = a2; s.c = c2;
  }
  await s.say(s.a, { type: 'photo-close' });
  const c3 = customer();
  await s.rooms.onClientClose(s.c); await s.join(c3, 'customer', 'r1', { resume: true });
  assert.deepEqual(photosOf(c3).map(m => m.type), ['photo-ready', 'photo-closed'], 'closed meanwhile: their page may still show it');
});

test('찾는 중에 다시 접속하면 찾고 있다는 말과 나중에 결과를 받는다', async () => {
  const { s, c } = await call({ waits: true }), c2 = customer();
  await s.ask(c);
  await s.rooms.onClientClose(c); await s.join(c2, 'customer', 'r1', { resume: true });
  assert.equal(last(c2).type, 'photo-busy');
  s.asked[0].resolve(query()); await settle();
  assert.equal(last(c2).type, 'photo-result');
});

test('AI가 실패하면 down을 보내고 통화 메시지는 계속 처리한다', async () => {
  const { s, a, c } = await call({ waits: true });
  await s.say(c, { type: 'call-publish', jsep: { type: 'offer', sdp: '' } });
  await s.say(c, { type: 'photo-ask', text: '질문' }); // comes back although the answer has not
  await s.say(c, { type: 'call-ice', target: 'pub', candidate: null });
  assert.equal(s.janus.trickled, 1);
  await settle();
  s.asked[0].reject(new Error('ollama 500')); await settle();
  for (const x of [a, c]) assert.deepEqual(last(x), { type: 'photo-error', reason: 'down' });
  s.waits = false;
  await s.ask(a);
  assert.equal(last(c).type, 'photo-result', 'and may be asked again');
});

test('사진 쪽이 고장 나도 들어오기, 나가기, 공유는 그대로다', async () => {
  const broken = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : () => { throw new Error('비밀 글'); }) });
  const rooms = createRooms({ janus: janus(), ctrlHandle: 1, docker: {}, pool: {}, photos: broken }), a = conn(), c = customer();
  await rooms.onClientMessage(a, { type: 'join', room: 'r', role: 'agent' });
  await rooms.onClientMessage(c, { type: 'join', room: 'r', role: 'customer' });
  await rooms.onClientMessage(c, { type: 'photo-ask', text: 'x' });
  await rooms.onClientMessage(c, { type: 'screen', on: true });
  assert.equal(rooms.mayView('r', 'g1', 1), false);
  await rooms.onClientMessage(c, { type: 'leave' });
  assert.deepEqual(a.sent.map(m => m.type), ['joined', 'peer-joined', 'peer-screen', 'peer-screen', 'peer-left', 'ended']);
});

test('모델을 아직 불러오는 중이면 down이 아니라 기다린다', async () => {
  const s = setup(), loading = deferred(), photoInProgress = deferred(), a = conn(), c = customer();
  s.warm = () => loading.promise; s.idle = () => photoInProgress.promise;
  await s.join(a, 'agent'); await s.join(c, 'customer');
  await s.ask(c);
  assert.deepEqual([last(a).type, s.asked.length], ['photo-busy', 0]);
  loading.resolve(); await settle();
  assert.equal(s.asked.length, 0, 'its 20 seconds must not go by behind a photo');
  photoInProgress.resolve(); await settle();
  assert.equal(last(a).type, 'photo-result');
  assert.equal(s.warmed, 1);
  await s.ask(a);
  assert.equal(s.warmed, 1, 'still loaded');
  s.clock += 40 * 60_000;
  await s.ask(a);
  assert.equal(s.warmed, 2, 'unloaded by itself after half an hour');
});

test('불러오기가 끝나지 않으면 언젠가는 down, 미리 부르기가 실패했으면 물을 때 다시 부른다', async () => {
  const s = setup({ waitMs: 20 }), a = conn(), c = customer();
  s.warm = () => new Promise(() => {});
  await s.join(a, 'agent'); await s.join(c, 'customer'); await s.ask(a);
  await new Promise(r => setTimeout(r, 40)); await settle();
  assert.deepEqual([last(c), s.asked.length], [{ type: 'photo-error', reason: 'down' }, 0]);
  const t = setup();
  t.warm = async () => { throw new Error('ollama unreachable: ECONNREFUSED'); };
  await t.join(conn(), 'agent'); const d = customer(); await t.join(d, 'customer'); await settle();
  await t.ask(d);
  assert.deepEqual(last(d), { type: 'photo-error', reason: 'down' });
  t.warm = async () => {};
  await t.ask(d);
  assert.deepEqual([last(d).type, t.warmed], ['photo-result', 3]);
});

test('올린 사진이 없으면 empty, 맞는 것이 없으면 빈 결과', async () => {
  const { s, a, c } = await call({ photos: 0 });
  await s.ask(a);
  assert.deepEqual([last(a), last(c), s.asked.length], [{ type: 'photo-error', reason: 'empty' }, { type: 'photo-error', reason: 'empty' }, 0]);
  s.list.push(photo(1));
  s.query = query({ cats: ['까미'] });
  await s.ask(a);
  assert.deepEqual([last(c).items, last(c).exact], [[], false]);
});

test('크게 보기는 지금 나온 사진만, 돌아가기도 누구나', async () => {
  const { s, a, c } = await call({ photos: 13 });
  await s.ask(a);
  await s.say(a, { type: 'photo-open', id: 13 });
  assert.equal(last(c).open, 13);
  const n = c.sent.length;
  for (const id of [1, 99]) await s.say(a, { type: 'photo-open', id }); // the thirteenth is not out yet
  assert.equal(c.sent.length, n);
  await s.say(c, { type: 'photo-open', id: null });
  assert.equal(last(a).open, null);
  await s.say(c, { type: 'photo-close' });
  assert.equal(last(a).type, 'photo-closed');
  await s.say(a, { type: 'photo-open', id: 13 });
  assert.equal(last(c).type, 'photo-closed');
});

test('통화 중에 주인이 사진을 지우거나 고쳐도 결과는 이어진다', async () => {
  const { s, a, c } = await call({ photos: 14 });
  await s.ask(a);
  await s.say(a, { type: 'photo-open', id: 14 });
  s.list = s.list.filter(p => p.id !== 14);
  s.list.find(p => p.id === 13).takenOn = '2024-01-02';
  s.list.find(p => p.id === 12).memo.cats = [];
  assert.equal(s.rooms.mayView('r1', 'g1', 14), false);
  await s.say(c, { type: 'photo-more' });
  assert.deepEqual([last(a).open, last(a).items.length, last(a).items[0], last(a).more], [null, 13, { id: 13, takenOn: '2024-01-02' }, false]);
});

test('mayView: 그 방에 있는 고객이 지금 결과의 사진만', async () => {
  const { s, a, c } = await call({ photos: 14 });
  const may = (id = 14, guest = 'g1', room = 'r1') => s.rooms.mayView(room, guest, id);
  assert.equal(may(), false, 'nothing asked yet');
  await s.ask(a);
  assert.equal(may(), true);
  for (const args of [[1], [99], [14, 'g2'], [14, null], [14, ''], [14, 'g1', 'r2'], [NaN], ['14']]) assert.equal(may(...args), false, String(args));
  await s.say(a, { type: 'photo-more' });
  assert.equal(may(1), true);
  s.query = query({ cats: ['까미'] });
  await s.ask(a);
  assert.equal(may(), false, 'a new result takes the place of the old');
  s.query = query();
  await s.ask(a);
  const left = s.say(c, { type: 'leave' });
  assert.equal(may(), false, 'at once');
  await left;
  assert.equal(may(), false);
});

test('mayView: 주인이 끝내거나 오래 끊기면 false', async () => {
  const { s, a } = await call();
  await s.ask(a);
  assert.equal(s.rooms.mayView('r1', 'g1', 1), true);
  const over = s.say(a, { type: 'leave' });
  assert.equal(s.rooms.mayView('r1', 'g1', 1), false);
  await over;
});

test('다른 상담사가 주인의 자리에 들어오면 사진은 닫히고 그 사람은 아무것도 받지 않는다', async () => {
  const { s, a, c } = await call(), other = conn({ isOwner: false });
  await s.ask(a);
  const joining = s.join(other, 'agent', 'r1', { resume: true });
  await s.say(c, { type: 'photo-open', id: 1 });
  await joining; await s.ask(other); await s.ask(c);
  assert.deepEqual(photosOf(other), []);
  assert.deepEqual(photosOf(c).slice(-2).map(m => m.type), ['photo-closed', 'photo-off'], 'and their button goes');
  assert.deepEqual([s.rooms.mayView('r1', 'g1', 1), s.asked.length], [false, 1]);
  const c2 = customer();
  await s.rooms.onClientClose(c); await s.join(c2, 'customer', 'r1', { resume: true });
  assert.deepEqual(photosOf(c2).map(m => m.type), ['photo-off']);
  const back = conn();
  await s.join(back, 'agent'); await settle();
  assert.equal(photosOf(c2).some(m => m.type === 'photo-ready'), true);
});

test('로그에 질문 글이 없다', async t => {
  const lines = [];
  for (const k of ['log', 'warn', 'error']) t.mock.method(console, k, (...x) => lines.push(x.join(' ')));
  const { s, a } = await call({ waits: true });
  await s.ask(a, '비밀 질문'); s.asked[0].resolve(query({ words: ['비밀'] })); await settle();
  await s.ask(a, '비밀 질문'); s.asked[1].reject(new Error('비밀 질문')); await settle();
  const all = lines.join('\n');
  assert.match(all, /photos found 3 in \d+ms/);
  assert.match(all, /photo question failed \d+ms/);
  assert.doesNotMatch(all, /비밀|나비|하품/);
});

test('모델은 하던 사진 한 장을 마친 뒤에야 비었다고 한다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const describing = deferred(), states = ['waiting'];
  const store = { cats: () => [{ name: '나비' }], next: () => (states.length ? 1 : null), waiting: () => states.length, file: () => new URL(import.meta.url).pathname, handedCats: () => [], setMemo: () => Boolean(states.pop()), putBack() {}, fail() {} };
  const worker = createWorker({ store, ai: { describe: () => describing.promise }, busy: () => false });
  t.after(() => worker.stop());
  await worker.idle();
  worker.start(); t.mock.timers.tick(1); await settle();
  let idle = false;
  worker.idle().then(() => { idle = true; });
  await settle();
  assert.equal(idle, false);
  describing.resolve({ cats: [] }); await settle();
  assert.equal(idle, true);
});

test('진짜 저장소와 주소로: 통화 중인 고객의 브라우저만 결과의 사진을 받는다', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'call-photos-'));
  const serve = async handler => { const srv = http.createServer(handler); await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); }); return `http://127.0.0.1:${srv.address().port}`; };
  const url = await serve((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({ message: { content: JSON.stringify(query({ cats: [], actions: [] })) } }))); });
  const auth = createAuth({ password: 'p'.repeat(12), secret: 's' }), view = createPhotoView();
  const rooms = createRooms({ janus: janus(), ctrlHandle: 1, docker: {}, pool: {}, photos: view });
  const photos = await openPhotos({ owner: '주인', dir, url, model: 'm', busy: () => true, page: '/nowhere', view, who: h => (h === 'who=owner' ? { id: '1', name: '주인' } : null),
    mayView: (room, cookie, id) => rooms.mayView(room, auth.guestOf(cookie), id) });
  t.after(() => { photos.stop(); rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(['who=owner', 'agent=x', undefined].map(photos.owns), [true, false, false]);
  const base = await serve((req, res) => photos.handle(req, res));
  const own = { cookie: 'who=owner', 'sec-fetch-site': 'same-origin' }, guest = '11111111-1111-4111-8111-111111111111';
  await fetch(base + '/photos/api/cats', { method: 'PUT', headers: own, body: JSON.stringify({ cats: [{ name: '나비', nicknames: [], looks: '' }] }) });
  const body = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#a40' } }).jpeg().toBuffer();
  const { id } = await (await fetch(base + '/photos/api/upload', { method: 'POST', headers: own, body })).json();
  const memo = { cats: [{ name: '나비', action: '잠', posture: '식빵', face: '', note: '' }], place: '', note: '' };
  await fetch(`${base}/photos/api/photo/${id}`, { method: 'POST', headers: own, body: JSON.stringify({ memo }) });

  const picture = async (cookie, room = 'r1') => (await fetch(`${base}/photos/media/${id}?room=${room}&size=thumb`, { headers: cookie ? { cookie } : {} })).status;
  const a = conn({ isOwner: photos.owns('who=owner') }), cookie = `x=1; guest=${guest}`, c = customer(auth.guestOf(cookie));
  await rooms.onClientMessage(a, { type: 'join', room: 'r1', role: 'agent' });
  await rooms.onClientMessage(c, { type: 'join', room: 'r1', role: 'customer' });
  assert.equal(await picture(cookie), 401);
  await rooms.onClientMessage(c, { type: 'photo-ask', text: '사진' });
  for (let i = 0; i < 100 && last(c).type !== 'photo-result'; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(last(c).items, [{ id, takenOn: null }]);
  assert.deepEqual([await picture(cookie), await picture(null), await picture(cookie.replace(/1$/, '2')), await picture(cookie, 'r2'), await picture('who=owner')], [200, 401, 401, 401, 200]);
  await rooms.onClientMessage(a, { type: 'photo-close' });
  assert.equal(await picture(cookie), 401);
});

test('한 결과는 240장까지: 그 뒤에는 더 없고, 많다고 알려 준다', async () => {
  const { s, a } = await call({ photos: 300 });
  await s.ask(a);
  assert.deepEqual([last(a).more, last(a).tooMany], [true, undefined]);
  for (let i = 0; i < 25; i++) { s.clock += 1000; await s.say(a, { type: 'photo-more' }); }
  assert.deepEqual([last(a).items.length, last(a).more, last(a).tooMany], [240, false, true]);
  assert.equal(photosOf(a).filter(m => m.type === 'photo-result').length, 20);
  assert.equal(s.rooms.mayView('r1', 'g1', 1), false);
  const few = await call({ photos: 240 });
  await few.s.ask(few.a);
  for (let i = 0; i < 19; i++) await few.s.say(few.a, { type: 'photo-more' });
  assert.deepEqual([last(few.a).items.length, last(few.a).tooMany], [240, undefined]);
});

test('바뀌는 것이 없는 메시지는 아무 일도 하지 않고, 목록은 한 번에 읽는다', async () => {
  const { s, a, c } = await call({ photos: 30 });
  await s.ask(a);
  assert.equal(s.reads, 1);
  await s.say(a, { type: 'photo-open', id: 30 });
  const n = c.sent.length, { reads } = s;
  for (let i = 0; i < 5; i++) await s.say(a, { type: 'photo-open', id: 30 });
  await s.say(a, { type: 'photo-open', id: null });
  await s.say(c, { type: 'photo-open', id: null });
  assert.deepEqual([c.sent.length, s.reads], [n + 1, reads + 1]);
});

test('너무 많은 사진 메시지는 조용히 버리고, 통화 메시지와 상대의 것은 세지 않는다', async () => {
  const { s, a, c } = await call({ photos: 30 });
  await s.ask(a);
  await s.say(c, { type: 'call-publish', jsep: { type: 'offer', sdp: '' } });
  const n = a.sent.length, own = c.sent.length;
  for (let i = 0; i < 1000; i++) await s.say(c, { type: 'photo-open', id: i % 2 ? null : 30 });
  const got = a.sent.length - n;
  assert.ok(got >= 40 && got <= 80, String(got)); // each one opened is also closed: going back is never dropped
  assert.equal(c.sent.length - own, got, 'nothing says so');
  await s.say(c, { type: 'call-ice', target: 'pub', candidate: null });
  assert.equal(s.janus.trickled, 1);
  await s.say(a, { type: 'photo-more' });
  assert.equal(last(c).items.length, 24);
  s.clock += 1000;
  const m = a.sent.length;
  await s.say(c, { type: 'photo-open', id: 29 });
  assert.equal(a.sent.length, m + 1, 'a moment later it goes on');
  for (let i = 0; i < 100; i++) await s.say(c, { type: 'photo-open', id: i % 2 ? null : 30 });
  await s.say(c, { type: 'photo-close' });
  assert.equal(last(a).type, 'photo-closed', 'closing always counts');
});

test('기다리는 시간은 물은 때부터 세고, 줄에 선 동안도 들어간다', async () => {
  const s = setup({ waits: true, waitMs: 30 }), rooms = [];
  for (const id of ['r1', 'r2']) {
    const a = conn(), c = customer(id);
    await s.join(a, 'agent', id); await s.join(c, 'customer', id); await s.ask(a, id);
    rooms.push(a);
  }
  assert.deepEqual(s.asked.map(x => x.text), ['r1'], 'one at a time');
  await new Promise(r => setTimeout(r, 60)); await settle();
  for (const a of rooms) assert.deepEqual(last(a), { type: 'photo-error', reason: 'down' });
  // asked a moment later, the second may still reach the model for that moment, not for a time of its own
  assert.ok(s.asked.every(x => x.signal.aborted));
});

test('줄에 선 질문은 방마다 가장 새것 하나다', async () => {
  const s = setup({ waits: true }), a = conn(), c = customer(), a2 = conn(), c2 = customer('g2');
  await s.join(a, 'agent'); await s.join(c, 'customer'); await s.join(a2, 'agent', 'r2'); await s.join(c2, 'customer', 'r2');
  await s.ask(a, '첫째');
  for (const text of ['하나', '둘', '셋']) { await s.ask(a2, text); if (text !== '셋') await s.say(a2, { type: 'photo-close' }); }
  s.asked[0].resolve(query()); await settle();
  assert.deepEqual(s.asked.map(x => x.text), ['첫째', '셋']);
  s.asked[1].resolve(query()); await settle();
  assert.equal(last(c2).type, 'photo-result');
});

test('다른 상담사가 주인의 자리에 들어오는 중에는 결과가 나가지 않는다', async () => {
  const { s, a, c } = await call({ waits: true });
  await s.ask(a);
  let go;
  s.janus.detach = () => new Promise(r => { go = r; });
  await s.say(c, { type: 'call-publish', jsep: { type: 'offer', sdp: '' } });
  await s.say(a, { type: 'call-publish', jsep: { type: 'offer', sdp: '' } });
  const other = conn({ isOwner: false }), joining = s.join(other, 'agent');
  await settle();
  assert.equal(typeof go, 'function', 'still coming in');
  s.asked[0].resolve(query()); await settle();
  assert.equal([...photosOf(a), ...photosOf(c), ...photosOf(other)].some(m => m.type === 'photo-result'), false);
  s.janus.detach = async () => {}; go?.(); await joining;
  assert.deepEqual(photosOf(c).slice(-2).map(m => m.type), ['photo-closed', 'photo-off']);
});

test('조건 여러 개를 한꺼번에 빼도 마지막 것으로 한 번만 찾고, 방이 여럿이면 한 번에 하나씩', async () => {
  const s = setup(), rooms = [];
  s.query = query({ words: ['하나', '둘', '셋', '넷'] });
  for (const id of ['r1', 'r2']) { const a = conn(), c = customer(id); await s.join(a, 'agent', id); await s.join(c, 'customer', id); await s.ask(a); rooms.push({ a, c }); }
  s.searches = 0;
  for (const { a, c } of rooms) for (const [i, w] of ['하나', '둘', '셋', '넷', '넷'].entries()) await s.say(i % 2 ? a : c, { type: 'photo-drop', key: `words:${w}` });
  assert.equal(s.searches, 0, 'not in the way of the messages behind them');
  const { a, c } = rooms[0], n = a.sent.length;
  await new Promise(setImmediate);
  assert.equal(s.searches, 1);
  await settle();
  assert.deepEqual([s.searches, a.sent.length], [2, n + 1]);
  for (const x of [a, c, rooms[1].c]) assert.deepEqual(last(x).chips.map(y => y.key), ['cats:나비', 'actions:하품']);
});

test('빼자마자 닫거나 새로 물으면 뺀 조건의 결과는 오지 않는다', async () => {
  const { s, a, c } = await call();
  await s.ask(a);
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' }); await s.say(c, { type: 'photo-close' }); await settle();
  assert.deepEqual([last(a).type, s.rooms.mayView('r1', 'g1', 1)], ['photo-closed', false]);
  await s.ask(a);
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' });
  s.query = query({ cats: [] });
  await s.ask(c);
  assert.deepEqual(last(a).chips.map(x => x.key), ['actions:하품']);
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' }); await settle();
  assert.deepEqual(last(a).chips, [], 'and the next one works');
});

test('다시 접속해도 사진 메시지의 한도는 새로 생기지 않는다', async () => {
  const { s, a, c } = await call({ photos: 30 });
  await s.ask(a);
  for (let i = 0; i < 100; i++) await s.say(c, { type: 'photo-open', id: i % 2 ? 29 : 30 });
  const c2 = customer();
  await s.rooms.onClientClose(c); await s.join(c2, 'customer', 'r1', { resume: true });
  const n = a.sent.length;
  await s.say(c2, { type: 'photo-open', id: last(a).open === 30 ? 29 : 30 });
  assert.equal(a.sent.length, n);
  await s.say(c2, { type: 'photo-open', id: null });
  assert.deepEqual([last(a).open, last(c2).open], [null, null], 'but back is always back');
  await s.say(a, { type: 'photo-open', id: 28 });
  assert.equal(last(c2).open, 28, 'the other has their own');
});

test('결과를 만들지 못하면 down이고, 나간 적 없는 사진은 볼 수 없다', async () => {
  const { s, a, c } = await call({ photos: 30 }), may = id => s.rooms.mayView('r1', 'g1', id);
  s.broken = true;
  await s.ask(a);
  for (const x of [a, c]) assert.deepEqual(last(x), { type: 'photo-error', reason: 'down' });
  assert.equal(may(30), false);
  s.broken = false;
  await s.ask(a);
  assert.equal(last(c).type, 'photo-result');
  s.broken = true;
  await s.say(a, { type: 'photo-more' });
  assert.deepEqual([last(c), may(30), may(15)], [{ type: 'photo-error', reason: 'down' }, true, false]);
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' }); await settle();
  assert.deepEqual([last(a).type, may(30)], ['photo-error', true], 'the one before stays');
  s.broken = false;
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' }); await settle();
  assert.deepEqual(last(c).chips.map(x => x.key), ['cats:나비']);
});

test('조건을 뺀 뒤 찾다가 보내지도 못하면 서버는 그대로다', async () => {
  const { s, a, c } = await call(), send = c.send;
  await s.ask(a);
  await s.say(a, { type: 'photo-drop', key: 'actions:하품' });
  c.send = () => { throw new Error('비밀 글'); };
  await settle(); // thrown there, it would end the process
  c.send = send;
  await s.ask(a);
  assert.equal(last(c).type, 'photo-result');
});

test('사진이 없으면 모델을 미리 부르지 않는다: 화면 공유가 쓸 그래픽 메모리다', async () => {
  const { s } = await call({ photos: 0 });
  assert.equal(s.warmed, 0);
  assert.equal((await call()).s.warmed, 1);
});

test('아직 한 장도 분석되지 않았으면 analysing, 한 장이라도 되었으면 찾는다', async () => {
  const { s, a, c } = await call({ photos: 2 });
  for (const p of s.list) Object.assign(p, { state: 'waiting', memo: null });
  await s.ask(a);
  for (const x of [a, c]) assert.deepEqual(last(x), { type: 'photo-error', reason: 'analysing' });
  assert.equal(s.asked.length, 0);
  Object.assign(s.list[0], photo(1));
  await s.ask(c);
  assert.deepEqual(last(a).items.map(i => i.id), [1]);
});
