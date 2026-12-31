import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analysisText, catsToSave, clean, cleanMemo, createSender, namesFor, pageOf, patiently, uploadAll, why } from '../photos.js';

const file = (name, size = 10) => ({ name, size });
const hash = async f => 'sha-' + f.name;

test('두 장씩 올리고 진행 수를 알린다', async () => {
  let open = 0, most = 0;
  const told = [];
  const send = async () => { most = Math.max(most, ++open); await new Promise(f => setTimeout(f, 2)); open--; return { isNew: true }; };
  const r = await uploadAll(['a', 'b', 'c', 'd', 'e'].map(n => file(n)), { send, hash, onChange: p => told.push(p.done + p.skipped + p.failed) });
  assert.equal(most, 2);
  assert.deepEqual(told, [1, 2, 3, 4, 5]);
  assert.deepEqual(r, { done: 5, skipped: 0, failed: [] });
});

test('연결이 끊기면 실패한 것만 돌려주고, 다시 하면 이미 올라간 것은 건너뛴다', async () => {
  const stored = new Set();
  let up = true;
  const send = async (f, sha) => {
    if (stored.has(sha)) return { isNew: false };
    if (!up || f.name === 'c') { up = false; throw new TypeError('Failed to fetch'); }
    stored.add(sha);
    return { isNew: true };
  };
  const files = ['a', 'b', 'c', 'd'].map(n => file(n));
  const first = await uploadAll(files, { send, hash, atOnce: 1 });
  assert.deepEqual(first, { done: 2, skipped: 0, failed: [files[2], files[3]] });
  up = true;
  const again = await uploadAll(files, { send: async (f, sha) => (stored.has(sha) ? { isNew: false } : { isNew: true }), hash });
  assert.deepEqual(again, { done: 2, skipped: 2, failed: [] });
});

test('한 장이 거절돼도 나머지는 올라간다', async () => {
  const told = [];
  const send = async f => { if (f.name === 'b') throw Object.assign(new Error(), { error: 'not-image' }); return { isNew: true }; };
  const files = ['a', 'b', 'c'].map(n => file(n));
  const r = await uploadAll(files, { send, hash, onChange: p => p.error && told.push([p.file.name, p.error.error]) });
  assert.deepEqual(r, { done: 2, skipped: 0, failed: [files[1]] });
  assert.deepEqual(told, [['b', 'not-image']]);
});

test('every photo would be refused alike: the rest is not sent', async () => {
  const sent = [];
  const send = async f => { sent.push(f.name); throw Object.assign(new Error(), { error: 'disk-full', stop: true }); };
  const files = ['a', 'b', 'c', 'd'].map(n => file(n));
  const r = await uploadAll(files, { send, hash, atOnce: 1 });
  assert.deepEqual(sent, ['a']);
  assert.deepEqual(r.failed, files);
});

// the server's answers in turn; what was asked of it is kept
const server = (...answers) => {
  const asked = [], waited = [];
  const send = createSender({
    fetch: async (url, o) => { asked.push([url, o.body?.name ?? null]); const [status, body = {}] = answers.shift(); return { ok: status === 200, status, json: async () => body }; },
    wait: async ms => { waited.push(ms); },
  });
  return { send, asked, waited };
};

test('a photo the server has is not sent', async () => {
  const s = server([200, { id: 3, isNew: false }]);
  assert.deepEqual(await s.send(file('a'), 'ab'), { id: 3, isNew: false });
  assert.deepEqual(s.asked, [['/photos/api/upload?sha=ab', null]]);
});

test('a new one is asked about, then sent', async () => {
  for (const unknown of [[400, { error: 'empty' }], [415, { error: 'not-image' }]]) {
    const s = server(unknown, [200, { id: 4, isNew: true }]);
    assert.deepEqual(await s.send(file('a'), 'ab'), { id: 4, isNew: true });
    assert.deepEqual(s.asked.map(a => a[1]), [null, 'a']);
  }
});

test('busy is waited out, not a failure', async () => {
  const s = server([429, { error: 'busy' }], [400, { error: 'empty' }], [503, { error: 'busy' }], [400, { error: 'empty' }], [429, { error: 'busy' }], [400, { error: 'empty' }], [200, { id: 5, isNew: true }]);
  assert.equal((await s.send(file('a'), 'ab')).id, 5);
  assert.equal(s.waited.length, 3);
});

test('a server too busy or too slow is tried a few times, not for ever', async () => {
  for (const error of ['busy', 'too-heavy']) {
    let asked = 0;
    const send = createSender({ fetch: async (url, o) => { asked++; const [status, e] = o.body ? [503, error] : [400, 'empty']; return { ok: false, status, json: async () => ({ error: e }) }; }, wait: async () => {} });
    await assert.rejects(send(file('a'), 'ab'), { error, stop: false });
    assert.equal(asked, 8, error); // asked and sent, four times
  }
});

test('waiting for another upload does not use up those tries', async () => {
  let left = 50;
  assert.equal(await patiently(async () => { if (left--) throw { busy: true, status: 429 }; return 'ok'; }, { wait: async () => {} }), 'ok');
});

test('a picture with too many pixels is told apart from a file over 30 MB', async () => {
  const refused = async body => server([413, body]).send(file('a'), 'ab').then(() => assert.fail(), e => why(e));
  assert.notEqual(await refused({ error: 'too-many-pixels' }), await refused({ error: 'too-big' }));
  assert.equal(await refused({}), why({ error: 'too-big' }));
});

test('a refusal says why, and whether the others would fare the same', async () => {
  const refused = async (status, error) => server([status, error ? { error } : {}]).send(file('a'), 'ab').then(() => assert.fail(), e => [e.error, e.stop]);
  assert.deepEqual(await refused(507, 'disk-full'), ['disk-full', true]);
  assert.deepEqual(await refused(409, 'no-cats'), ['no-cats', true]);
  assert.deepEqual(await refused(503, 'unavailable'), ['unavailable', true]);
  assert.deepEqual(await refused(503), ['unavailable', true]);
  assert.deepEqual(await refused(401), ['login', true]);
  assert.deepEqual(await refused(403), ['owner', true]);
  assert.deepEqual(await refused(413, 'too-big'), ['too-big', false]);
});

test('a file over 30 MB is not sent at all', async () => {
  const s = server();
  await assert.rejects(s.send(file('a', 30 * 1024 * 1024 + 1), 'ab'), { error: 'too-big' });
  assert.deepEqual(s.asked, []);
});

test('each refusal has a sentence of its own', () => {
  const all = ['not-image', 'too-big', 'too-many-pixels', 'busy', 'too-heavy', 'disk-full', 'no-cats', 'unavailable', 'network', 'login', 'owner', 'bad', 'edited', 'gone', 'empty'].map(error => why({ error }));
  assert.equal(new Set(all).size, all.length);
  assert.equal(why(new TypeError('Failed to fetch')), why({ error: 'network' }));
});

test('invisible characters pasted along are taken out, those of emoji stay', () => {
  assert.equal(clean('\u200B흰\uFEFF 발\u0007\n둘째 줄\t끝'), '흰 발\n둘째 줄\t끝');
  assert.equal(clean('👨\u200D👩\u200D👧 ❤\uFE0F'), '👨\u200D👩\u200D👧 ❤\uFE0F');
  assert.equal(catsToSave([{ name: '\u200B나비\uFEFF', nicknames: '뚱\u200B냥', looks: '흰\u200B발' }]).cats[0].name, '나비');
  assert.deepEqual(catsToSave([{ name: '나비', nicknames: '뚱\u200B냥', looks: '흰\u200B발' }]).cats[0], { name: '나비', nicknames: ['뚱냥'], looks: '흰발' });
  const memo = { cats: [{ name: '나비', action: '잠', posture: '식빵', face: '눈\u200B', note: '\uFEFF자요' }], place: '소\u200B파', note: 'a\u200Bb' };
  assert.deepEqual(cleanMemo(memo), { cats: [{ name: '나비', action: '잠', posture: '식빵', face: '눈', note: '자요' }], place: '소파', note: 'ab' });
});

test('a name no longer registered stays selectable in the memo that has it', () => {
  assert.deepEqual(namesFor([{ name: '나비' }], { cats: [{ name: '까미' }, { name: '나비' }] }), ['나비', '까미', '모름']);
  assert.deepEqual(namesFor([], null), ['모름']);
});

test('saved cats keep their numbers, new ones have none, and the picture stays unless changed', () => {
  const r = catsToSave([
    { id: 2, name: ' 나비 ', nicknames: '나비야, 뚱냥이，', looks: ' 흰 발 ', photo: undefined },
    { id: 3, name: '까미', nicknames: '', looks: '', photo: null },
    { name: '콩', nicknames: '', looks: '', photo: 'QUJD' },
  ]);
  assert.deepEqual(r, { cats: [
    { id: 2, name: '나비', nicknames: ['나비야', '뚱냥이'], looks: '흰 발' },
    { id: 3, name: '까미', nicknames: [], looks: '', photo: null },
    { name: '콩', nicknames: [], looks: '', photo: 'QUJD' },
  ] });
});

test('cats the server would refuse are said before they are sent', () => {
  const cat = (name, nicknames = '') => ({ name, nicknames, looks: '' });
  for (const bad of [[cat('')], [cat('모름')], [cat('가'.repeat(21))], [cat('나비', 'a,b,c,d,e,f')], [cat('Nabi'), cat('까미', 'nabi')]]) assert.ok(catsToSave(bad).error, JSON.stringify(bad));
});

test('the analysis line', () => {
  const s = more => ({ waiting: 83, working: true, aiDown: false, stuck: false, ...more });
  assert.equal(analysisText(s(), 100), '17/100 분석 중이에요');
  assert.match(analysisText(s({ working: false }), 100, { resting: true }), /17\/100.*통화 중에는 분석을 쉬어요/);
  assert.match(analysisText(s({ aiDown: true }), 100), /AI가 꺼져 있어요/);
  assert.match(analysisText(s({ stuck: true }), 100), /저장/);
  assert.match(analysisText(s(), 100, { noCats: true }), /고양이를 등록/);
  assert.equal(analysisText(s({ waiting: 0 }), 100), '100장 모두 분석했어요');
  assert.equal(analysisText(s({ waiting: 0 }), 100, { failed: 2 }), '100장 중 98장을 분석했어요. 2장은 분석하지 못했어요');
  assert.equal(analysisText(s({ waiting: 0 }), 0), '');
});

test('the list in pages, never past its end', () => {
  const items = Array.from({ length: 65 }, (_, i) => i);
  assert.deepEqual(pageOf(items, 2, 30), { items: items.slice(60), page: 2, pages: 3 });
  assert.equal(pageOf(items, 9, 30).page, 2);
  assert.deepEqual(pageOf([], 3, 30), { items: [], page: 0, pages: 1 });
});
