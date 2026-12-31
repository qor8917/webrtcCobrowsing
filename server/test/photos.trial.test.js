// The 10-photo trial page (tools/photo-trial). Made-up pictures and words only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrial } from '../../tools/photo-trial/run.js';

const HOST = '127.0.0.1:8790';
const cats = [{ name: '나비', nicknames: ['치즈'], looks: '주황 줄무늬' }];
const score = {
  who: { bright: { graded: 8, right: 7 }, dark: { graded: 2, right: 0 } },
  action: { graded: 10, right: 8 }, posture: { graded: 10, right: 9 }, questions: { graded: 20, right: 19 },
  ms: { describe: [4200, 3900], understand: [800] },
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
      res.on('end', () => done({ status: res.statusCode, text: Buffer.concat(chunks).toString() }));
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
