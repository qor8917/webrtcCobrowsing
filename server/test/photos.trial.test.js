// The 10-photo trial page (tools/photo-trial). Made-up pictures and words only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrial } from '../../tools/photo-trial/run.js';
import { arrived, forgetMemos, tallies, verdicts } from '../../tools/photo-trial/score.js';

const HOST = '127.0.0.1:8790';
const cats = [{ name: '나비', nicknames: ['치즈'], looks: '주황 줄무늬' }];
const score = {
  who: { bright: { graded: 8, right: 7 }, dark: { graded: 2, right: 0 } },
  action: { graded: 10, right: 8 }, posture: { graded: 10, right: 9 }, questions: { graded: 20, right: 19 },
  ms: { describe: [4200, 3900], understand: [800] }, ungraded: { photos: 0, questions: 1 },
};
const memo = { cats: [{ name: '나비', action: '하품', posture: '식빵', face: '입', note: '비밀 메모' }], place: '소파', note: '' };
const jpeg = Buffer.from([0xff, 0xd8, 1, 2]).toString('base64');

const reply = body => ({ ok: true, status: 200, json: async () => body });
const ollama = answer => async url => url.endsWith('/api/tags') ? reply({ models: [{ name: 'm1' }] })
  : reply({ message: { content: JSON.stringify(answer) } });

async function setup(t, fetch = ollama(memo)) {
  const dir = await mkdtemp(join(tmpdir(), 'trial-'));
  const lines = [];
  const server = createTrial({ dir, url: 'http://ollama:11434', model: 'm1', fetch, log: l => lines.push(l) });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.close(); return rm(dir, { recursive: true, force: true }); });
  // http.request, because fetch() will not let a test choose the Host header
  const call = (path, { host = HOST, method = 'GET', type = 'application/json', body } = {}) => new Promise((done, reject) => {
    const req = request({ port: server.address().port, path, method, headers: { host, ...body !== undefined && type && { 'content-type': type } } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode, csp: res.headers['content-security-policy'], text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  const post = (path, body, o) => call(path, { method: 'POST', body, ...o });
  return { dir, lines, call, post, saved: () => readFile(join(dir, 'score.json'), 'utf8').catch(() => null) };
}

test('only the two local addresses are answered', async t => {
  const { call, post, saved } = await setup(t);
  for (const host of [HOST, 'localhost:8790']) assert.equal((await call('/', { host })).status, 200);
  for (const host of ['evil.example:8790', '127.0.0.1', '192.168.0.10:8790', '']) {
    for (const path of ['/', '/photos', '/status']) assert.equal((await call(path, { host })).status, 403, `${host} ${path}`);
    assert.equal((await post('/score', score, { host })).status, 403);
  }
  assert.equal(await saved(), null);
});

test('a POST without a JSON content type is refused: another website could send it unasked', async t => {
  const { post, saved } = await setup(t);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', '']) {
    assert.equal((await post('/score', score, { type })).status, 415);
  }
  assert.equal(await saved(), null);
});

test('score.json holds counts, times and the model name', async t => {
  const { post, saved } = await setup(t);
  assert.equal((await post('/score', score)).status, 200);
  assert.deepEqual(JSON.parse(await saved()), { model: 'm1', ...score });
});

test('a score with text or anything else in it is not written', async t => {
  const { post, saved } = await setup(t);
  const bad = [
    { ...score, note: '비밀' },
    { ...score, model: '비밀' },
    { ...score, action: { graded: '열', right: 1 } },
    { ...score, action: { graded: 1, right: 1, name: '나비' } },
    { ...score, who: { ...score.who, names: ['나비'] } },
    { ...score, ms: { describe: ['비밀.jpg'], understand: [] } },
    { ...score, ms: { describe: [], understand: [], questions: ['비밀'] } },
    { ...score, ms: { describe: {}, understand: [] } },
    { ...score, posture: { graded: -1, right: 0 } },
    { ...score, questions: { graded: 1, right: 2 } },
    { ...score, questions: undefined },
    { ...score, ungraded: undefined },
    { ...score, ungraded: { photos: '비밀.jpg', questions: 0 } },
    { ...score, ungraded: { photos: 0, questions: 0, names: ['비밀.jpg'] } },
    [score], 'null', '{', '"비밀"',
  ];
  for (const body of bad) assert.equal((await post('/score', body)).status, 400, JSON.stringify(body));
  assert.equal(await saved(), null);
});

test('photos: JPG, PNG and WebP are listed, HEIC only counted, nothing else is served', async t => {
  const { dir, call } = await setup(t);
  for (const name of ['a.jpg', 'b.JPEG', '고양이 1.png', 'd.webp', 'e.heic', 'score.json', 'memo.txt', '.hidden.jpg']) await writeFile(join(dir, name), name);
  assert.deepEqual(JSON.parse((await call('/photos')).text), { photos: ['a.jpg', 'b.JPEG', 'd.webp', '고양이 1.png'], heic: 1 });
  assert.equal((await call(`/photos/${encodeURIComponent('고양이 1.png')}`)).text, '고양이 1.png');
  for (const name of ['score.json', 'e.heic', '.hidden.jpg', '..%2Fsecret.jpg', '%E0%A4%A', 'none.jpg']) {
    assert.equal((await call(`/photos/${name}`)).status, 404, name);
  }
});

test('describe and understand hand back what the model said and how long it took', async t => {
  const query = { cats: ['치즈'], actions: ['하품'], postures: [], words: [], when: null };
  const { post, lines } = await setup(t, async (url, o) => {
    const asked = JSON.parse(o.body);
    return ollama(asked.messages.at(-1).images ? memo : query)(url);
  });
  const seen = JSON.parse((await post('/describe', { image: jpeg, cats })).text);
  assert.deepEqual(seen.memo, memo);
  assert.ok(Number.isInteger(seen.ms));
  const asked = JSON.parse((await post('/understand', { question: '비밀 질문', cats })).text);
  assert.deepEqual(asked.query, { ...query, cats: ['나비'] });
  // the terminal gets counts and times only
  assert.equal(lines.length, 2);
  assert.match(lines.join('\n'), /^describe 1: \d+ms\nunderstand 1: \d+ms$/);
});

const picture = (length = 8) => { const b = Buffer.alloc(length, 7); b.set([0xff, 0xd8, 0xff]); return b; };

test('a reference photo reaches the model as sent, and neither the terminal nor score.json hears of it', async t => {
  const asked = [], reference = picture(64);
  const { post, lines, saved } = await setup(t, async (url, o) => { asked.push(JSON.parse(o.body)); return ollama(memo)(url); });
  const withPhoto = [{ ...cats[0], photo: reference.toString('base64') }, { name: '까미', nicknames: [], looks: '검정' }];
  assert.equal((await post('/describe', { image: jpeg, cats: withPhoto })).status, 200);
  assert.deepEqual(asked[0].messages.flatMap(m => m.images ?? []), [reference.toString('base64'), jpeg]);
  await post('/score', score);
  assert.match(lines.join('\n'), /^describe 1: \d+ms$/);
  assert.deepEqual(JSON.parse(await saved()), { model: 'm1', ...score });
});

test('a reference photo that is not a JPEG or is too large is refused before the model is asked', async t => {
  let calls = 0;
  const { post, lines } = await setup(t, async url => { calls++; return ollama(memo)(url); });
  const send = photo => post('/describe', { image: jpeg, cats: [{ ...cats[0], photo }] });
  const bad = [Buffer.from('\x89PNG....').toString('base64'), Buffer.from([0xff, 0xd8]).toString('base64'), 'data:image/jpeg;base64,' + picture().toString('base64'),
    picture(256 * 1024 + 1).toString('base64'), 7, {}, ['x']];
  for (const photo of bad) assert.equal((await send(photo)).status, 400, String(photo).slice(0, 30));
  assert.equal(calls, 0);
  assert.deepEqual(lines, []);
  assert.equal((await send(picture(256 * 1024).toString('base64'))).status, 200);
  for (const none of [undefined, null, '']) assert.equal((await send(none)).status, 200);
});

test('the request limit holds with reference photos', async t => {
  const { post } = await setup(t);
  const many = Array.from({ length: 10 }, () => ({ ...cats[0], photo: 'A'.repeat(900 * 1024) }));
  assert.equal((await post('/describe', { image: jpeg, cats: many })).status, 413);
});

test('the page may show a reference photo it holds itself, and nothing from elsewhere', async t => {
  const { dir, call } = await setup(t);
  await writeFile(join(dir, 'a.jpg'), 'x');
  const { csp } = await call('/');
  assert.match(csp, /img-src 'self' data:;/);
});

test('a question the model fails still says how long it took: slow ones must not drop out of the times', async t => {
  const { post } = await setup(t, ollama('?'));
  const r = JSON.parse((await post('/understand', { question: '하품', cats })).text);
  assert.equal(r.error, 'bad');
  assert.ok(Number.isInteger(r.ms));
});

test('the browser asking for an icon gets an empty answer, not an error', async t => {
  const { call } = await setup(t);
  assert.equal((await call('/favicon.ico')).status, 204);
});

test('cats without a name are refused before the model is asked', async t => {
  let calls = 0;
  const { post } = await setup(t, async () => { calls++; });
  for (const bad of [[], [{ name: '  ', nicknames: [], looks: '' }], 'x', [null]]) {
    assert.equal((await post('/describe', { image: jpeg, cats: bad })).status, 400);
    assert.equal((await post('/understand', { question: '하품', cats: bad })).status, 400);
  }
  assert.equal(calls, 0);
});

test('an AI that is off or has no model is said so', async t => {
  const off = await setup(t, async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); });
  assert.deepEqual(JSON.parse((await off.call('/status')).text), { ai: 'off', model: 'm1' });
  const r = await off.post('/describe', { image: jpeg, cats });
  assert.equal(r.status, 502);
  assert.equal(JSON.parse(r.text).error, 'off');
  assert.match(off.lines.join('\n'), /^describe failed 1$/);

  const empty = await setup(t, async url => url.endsWith('/api/tags') ? reply({ models: [] }) : { ok: false, status: 404 });
  assert.equal(JSON.parse((await empty.call('/status')).text).ai, 'no-model');
  assert.equal(JSON.parse((await empty.post('/understand', { question: '하품', cats })).text).error, 'no-model');

  const on = await setup(t);
  assert.equal(JSON.parse((await on.call('/status')).text).ai, 'on');
});

test('the page gets its arithmetic from score.js', async t => {
  const { call } = await setup(t);
  const r = await call('/score.js');
  assert.equal(r.status, 200);
  assert.match(r.text, /export function tallies/);
});

// The grading arithmetic. state is what the page keeps in the browser.
const cat = (who, action, posture) => ({ who, action, posture });
const seen = (marks, more) => ({ memo: { cats: marks.map(() => ({})) }, marks, dark: false, missed: 0, ...more });
const asked = (right, ms = 1000) => ({ right, ms });
const state = (photos, questions = []) => ({ photos, questions, ms: { describe: [4000] } });

test('who is counted apart for dark photos, and a missed cat is wrong in all three', () => {
  const got = tallies(['a', 'b'], state({ a: seen([cat(true, true, false)], { missed: 1 }), b: seen([cat(false, true, true)], { dark: true }) }));
  assert.deepEqual(got, {
    who: { bright: { graded: 2, right: 1 }, dark: { graded: 1, right: 0 } },
    action: { graded: 3, right: 2 }, posture: { graded: 3, right: 1 }, questions: { graded: 0, right: 0 },
    ms: { describe: [4000], understand: [] }, ungraded: { photos: 0, questions: 0 },
  });
});

test('ungraded: photos with a mark missing or no memo, and questions with no mark', () => {
  const photos = {
    half: seen([cat(true), cat(true, true, true)]), none: { memo: null, marks: [], missed: 0 },
    gone: seen([cat()]), // no longer in the folder
    empty: seen([]), failed: { memo: null, marks: [], missed: 1 },
  };
  const got = tallies(['half', 'none', 'new', 'empty', 'failed'], state(photos, [asked(true), asked(undefined), asked(false)]));
  assert.deepEqual(got.ungraded, { photos: 3, questions: 1 });
  assert.deepEqual(got.questions, { graded: 2, right: 1 });
});

test('a memo that arrives after a failure starts its grades over: the missed cat is in it now', () => {
  const p = { memo: null, error: 'timeout', marks: [], dark: true, missed: 1 };
  arrived(p, { memo: { cats: [{ name: '나비' }, { name: '모름' }] }, ms: 5 });
  assert.deepEqual(p, { memo: p.memo, error: undefined, marks: [{}, { who: false }], dark: true, missed: 0 });
  const failed = { memo: null, marks: [], missed: 1 };
  arrived(failed, { error: 'bad' });
  assert.deepEqual([failed.memo, failed.error, failed.missed], [null, 'bad', 1]);
});

test('new memos for all photos: every memo and grade goes at once, questions and the dark marks stay', () => {
  const s = state({ a: seen([cat(true, true, true)], { missed: 1, dark: true }), b: { memo: null, error: 'bad', marks: [], missed: 2, dark: false } }, [asked(true, 700)]);
  s.graded = true;
  forgetMemos(s);
  assert.deepEqual(s.photos, {
    a: { memo: null, error: undefined, marks: [], missed: 0, dark: true },
    b: { memo: null, error: undefined, marks: [], missed: 0, dark: false },
  });
  assert.deepEqual(s.questions, [asked(true, 700)]);
  // score.json is left as it was until something is graded again, and the old times are not mixed with new ones
  assert.equal(s.graded, false);
  assert.deepEqual(s.ms.describe, []);
  const got = tallies(['a', 'b'], s);
  assert.deepEqual([got.who.bright, got.who.dark, got.action, got.ungraded.photos], [{ graded: 0, right: 0 }, { graded: 0, right: 0 }, { graded: 0, right: 0 }, 2]);
});

test('a deleted question takes its time with it', () => {
  const s = state({}, [asked(true, 700), asked(true, 30000)]);
  s.questions.splice(1, 1);
  assert.deepEqual(tallies([], s).ms.understand, [700]);
});

test('no verdict until everything is graded; the pass marks count as passed', () => {
  const ten = (who, action, posture) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, seen([cat(i < who, i < action, i < posture)])]));
  const names = Object.keys(ten(0, 0, 0));
  const twenty = (right, ms) => Array.from({ length: 20 }, (_, i) => asked(i < right, ms));
  const judge = (photos, questions, list = names) => verdicts(tallies(list, state(photos, questions)));
  assert.deepEqual(judge(ten(9, 7, 7), twenty(18, 5000)), { who: true, action: true, posture: true, questions: true, time: true });
  assert.deepEqual(judge(ten(8, 6, 6), twenty(17, 5001)), { who: false, action: false, posture: false, questions: false, time: false });
  assert.deepEqual(judge(ten(10, 10, 10), twenty(20).slice(1)), { who: true, action: true, posture: true, questions: null, time: null });
  assert.deepEqual(judge(ten(10, 10, 10), twenty(20), [...names, 'new']), { who: null, action: null, posture: null, questions: true, time: true });
  assert.equal(judge({}, [...twenty(20), asked(undefined)], []).questions, null);
  assert.equal(judge({}, [...twenty(19), asked(true, 10001)], []).time, false);
  assert.equal(judge({}, [], []).who, null);
});
