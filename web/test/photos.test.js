import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analysisText, blankDraft, catsChanged, catsToSave, clean, cleanMemo, createSender, draftOf, hashFile, holdNew, listDue, mergeCats,
  hopeless, namesFor, ownChanges, pageOf, patiently, pause, saveCatList, uploadAll, uploadSummary, why } from '../photos.js';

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
  const all = ['unreadable', 'cats-changed', 'not-image', 'too-big', 'too-many-pixels', 'busy', 'too-heavy', 'disk-full', 'no-cats', 'unavailable', 'network', 'login', 'owner', 'bad', 'edited', 'gone', 'empty'].map(error => why({ error }));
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

// a connection that is down for the first `down` asks, on a clock of its own
const flaky = (down, more = {}) => {
  let time = 0, asked = 0;
  const waits = [], told = [];
  const send = createSender({
    fetch: async (url, o) => {
      if (asked++ < down) throw new TypeError('Failed to fetch');
      const [status, body] = o.body ? [200, { id: 1, isNew: true }] : [400, { error: 'empty' }];
      return { ok: status === 200, status, json: async () => body };
    },
    now: () => time, rest: async ms => { waits.push(ms); time += ms; }, onWait: w => told.push(w), ...more,
  });
  return { send, waits, told };
};

test('a short gap in the network is waited out with the same photo', async () => {
  const f = flaky(3);
  assert.deepEqual(await f.send(file('a'), 'ab'), { id: 1, isNew: true });
  assert.equal(f.waits.length, 3);
  assert.deepEqual([f.told[0], f.told.at(-1)], [true, false]);
});

test('after two minutes without the network it gives up, and the rest is not tried while the server cannot be reached', async () => {
  for (const reached of [false, true]) {
    const f = flaky(Infinity, { reachable: async () => reached });
    await assert.rejects(f.send(file('a'), 'ab'), { error: 'network', stop: !reached });
    const waited = f.waits.reduce((a, b) => a + b, 0);
    assert.ok(waited >= 120_000 && waited < 130_000, String(waited));
  }
});

test('a photo whose answer was lost on the way counts as sent, not as one that was there', async () => {
  let asked = 0;
  const send = createSender({
    fetch: async (url, o) => {
      asked++;
      if (asked === 2) throw new TypeError('lost'); // the bytes arrived, the answer did not
      const [status, body] = asked === 1 ? [400, { error: 'empty' }] : [200, { id: 7, isNew: false }];
      return { ok: status === 200, status, json: async () => body };
    },
    rest: async () => {},
  });
  assert.deepEqual(await send(file('a'), 'ab'), { id: 7, isNew: true });
});

test('an answer cut off in the middle is the network, not a success', async () => {
  let asked = 0;
  const send = createSender({ fetch: async () => ({ ok: true, status: 200, json: async () => { if (!asked++) throw new SyntaxError('cut'); return { id: 2, isNew: false }; } }), rest: async () => {} });
  assert.deepEqual(await send(file('a'), 'ab'), { id: 2, isNew: false });
  assert.equal(asked, 2);
});

test('the wait for the network ends as soon as the device says it is back', async () => {
  const events = new EventTarget(), started = Date.now();
  setTimeout(() => events.dispatchEvent(new Event('online')), 10);
  await pause(60_000, events);
  assert.ok(Date.now() - started < 5000);
});

const unreadable = async () => { throw new DOMException('gone', 'NotReadableError'); };

test('a file too large is not even read, one that cannot be read says to choose it again', async () => {
  let read = 0;
  await assert.rejects(hashFile({ size: 700 * 1024 * 1024, arrayBuffer: async () => { read++; } }), { error: 'too-big' });
  assert.equal(read, 0);
  await assert.rejects(hashFile({ size: 10, arrayBuffer: unreadable }), { error: 'unreadable' });
  // gone after it was read: fetch then fails as if the network had
  const f = flaky(Infinity);
  await assert.rejects(f.send({ name: 'a', size: 10, slice: () => ({ arrayBuffer: unreadable }) }, 'ab'), { error: 'unreadable' });
  assert.equal(f.waits.length, 0);
});

test('"you may close this" only when nothing is left over', () => {
  assert.match(uploadSummary({ done: 3, skipped: 1, failed: [] }), /3장.*1장.*닫아도 돼요/);
  const left = uploadSummary({ done: 3, skipped: 0, failed: [1, 2] });
  assert.match(left, /못 올린 사진 2장.*닫지 말고.*다시 올리기/);
  assert.doesNotMatch(left, /닫아도/);
  assert.doesNotMatch(uploadSummary({ done: 0, skipped: 2, failed: [] }), /닫아도/);
});

test('joiners, tabs and line breaks are taken out of names', () => {
  assert.deepEqual(catsToSave([{ name: '나\u200D비\t', nicknames: '뚱\n냥', looks: '' }]).cats[0], { name: '나비', nicknames: ['뚱냥'], looks: '' });
});

const stored = (id, name, more = {}) => ({ id, name, nicknames: [], looks: '검은 털', hasPhoto: false, ...more });

test('a cat added on another device joins the form, and what is typed stays', () => {
  const base = [stored(1, '나비')], drafts = base.map(draftOf);
  drafts[0].looks = '주황';
  const typing = { ...blankDraft(), name: '콩' };
  drafts.push(typing);
  const merged = mergeCats(drafts, base, [stored(1, '나비', { nicknames: ['나비야'] }), stored(2, '까미')]);
  assert.deepEqual(merged.map(d => [d.id, d.name, d.looks, d.nicknames]), [[1, '나비', '주황', '나비야'], [undefined, '콩', '', ''], [2, '까미', '검은 털', '']]);
  assert.equal(merged[0], drafts[0]); // the same object: the inputs write into it
  assert.equal(merged[1], typing);
});

test('a cat removed on another device leaves the form, unless it was being changed', () => {
  const base = [stored(1, '나비'), stored(2, '까미')];
  assert.deepEqual(mergeCats(base.map(draftOf), base, [stored(1, '나비')]).map(d => d.id), [1]);
  const drafts = base.map(draftOf);
  drafts[1].looks = '새로 적음';
  assert.deepEqual(mergeCats(drafts, base, [stored(1, '나비')]).map(d => [d.id, d.name]), [[1, '나비'], [undefined, '까미']]);
});

test('a first save whose answer was lost: the stored cats of the same names are adopted', () => {
  const drafts = [{ ...blankDraft(), name: ' 나비 ', photo: 'QUJD' }, { ...blankDraft(), name: '까미' }];
  const merged = mergeCats(drafts, [], [stored(1, '나비', { hasPhoto: true }), stored(2, '까미')]);
  assert.deepEqual(merged.map(d => [d.id, d.photo]), [[1, 'QUJD'], [2, undefined]]);
  // the empty form of a first visit gives way to what is stored
  assert.deepEqual(mergeCats([blankDraft()], [], [stored(1, '나비')]).map(d => d.id), [1]);
  assert.deepEqual(mergeCats([], [], []), [blankDraft()]);
});

test('unsaved means different from what is stored, not merely touched', () => {
  const base = [stored(1, '나비', { nicknames: ['a', 'b'] })], same = () => base.map(draftOf);
  assert.equal(catsChanged(same(), base), false);
  assert.equal(catsChanged([...same(), blankDraft()], base), false);
  assert.equal(catsChanged([{ ...same()[0], name: '나비 ', nicknames: 'a,b' }], base), false);
  assert.equal(catsChanged([{ ...same()[0], looks: 'x' }], base), true);
  assert.equal(catsChanged([{ ...same()[0], photo: null }], base), true);
  assert.equal(catsChanged([...same(), { ...blankDraft(), name: '콩' }], base), true);
});

test('the list is fetched only when it changed, at most every 30 s while analysing', () => {
  const due = more => listDue({ rev: 'b', have: 'a', waiting: 5, since: 31_000, ...more });
  assert.equal(due(), true);
  assert.equal(due({ rev: 'a' }), false);
  assert.equal(due({ since: 29_000 }), false);
  assert.equal(due({ since: 1000, waiting: 0 }), true);
});

test('new photos are held back, so that the list stays where the finger is', () => {
  const p = (...ids) => ids.map(id => ({ id }));
  assert.deepEqual(holdNew(p(1, 2, 3), null), { shown: p(1, 2, 3), fresh: 0, top: 3 });
  assert.deepEqual(holdNew(p(1, 2, 3, 4, 5), 3), { shown: p(1, 2, 3), fresh: 2, top: 3 });
  // nothing on the page to move
  assert.deepEqual(holdNew(p(4, 5), 3), { shown: p(4, 5), fresh: 0, top: 5 });
  assert.deepEqual(holdNew([], null), { shown: [], fresh: 0, top: 0 });
});

test('a save that waits its turn says which cats it knew when it was made, not what a poll has seen since', async () => {
  let base = [stored(1, '나비')];
  const bodies = [];
  const ask = async body => {
    bodies.push(structuredClone(body));
    if (bodies.length === 1) {
      base.push(stored(2, '까미')); // a poll, while we wait
      throw { busy: true, status: 429 };
    }
    return 'saved';
  };
  assert.equal(await saveCatList(ask, [{ id: 1, name: '나비' }], base, { wait: async () => {} }), 'saved');
  assert.deepEqual(bodies.map(b => b.known), [[1], [1]]);
});

test('a number the server no longer has is taken off the form, though nothing else is new', () => {
  const merged = mergeCats([{ ...blankDraft(), id: 9, name: '콩' }, draftOf(stored(1, '나비'))], [stored(1, '나비')], [stored(1, '나비')]);
  assert.deepEqual(merged.map(d => [d.id, d.name]), [[undefined, '콩'], [1, '나비']]);
});

test('files that can never go up do not keep the page open', () => {
  for (const error of ['not-image', 'too-big', 'too-many-pixels', 'empty', 'unreadable']) assert.ok(hopeless({ error }), error);
  for (const error of ['network', 'login', 'disk-full', 'busy', 'too-heavy', 'unavailable', undefined]) assert.ok(!hopeless({ error }), String(error));
  const only = uploadSummary({ done: 0, skipped: 0, failed: [], refused: [1, 2] });
  assert.match(only, /올릴 수 없는 파일 2개.*닫아도 돼요/);
  assert.doesNotMatch(only, /다시 올리기/);
  assert.match(uploadSummary({ done: 1, skipped: 0, failed: [1], refused: [1] }), /못 올린 사진 1장.*올릴 수 없는 파일 1개.*다시 올리기/);
});

test('any answer at all ends the wait for the network', async () => {
  const told = [];
  let asked = 0;
  const send = createSender({
    fetch: async () => { if (!asked++) throw new TypeError('down'); return { ok: false, status: 507, json: async () => ({ error: 'disk-full' }) }; },
    rest: async () => {}, onWait: w => told.push(w),
  });
  await assert.rejects(send(file('a'), 'ab'), { error: 'disk-full' });
  assert.deepEqual(told, [true, false]);
});

test('a phone that slept does not count the sleep as waiting', async () => {
  let time = 0, asked = 0;
  const send = createSender({
    fetch: async (url, o) => {
      if (asked++ < 3) throw new TypeError('down');
      return { ok: true, status: 200, json: async () => ({ id: 1, isNew: false }) };
    },
    now: () => time, rest: async () => { time += 10 * 60_000; },
  });
  assert.deepEqual(await send(file('a'), 'ab'), { id: 1, isNew: false });
});

test('an empty list is filled at once, however busy the analysis', () => {
  assert.equal(listDue({ rev: 'b', have: 'a', waiting: 5, since: 10, empty: true }), true);
  assert.equal(listDue({ rev: 'a', have: 'a', waiting: 5, since: 10, empty: true }), false);
});

test('an answer asked for before our own last change is told apart', () => {
  const own = ownChanges();
  const early = own.asked();
  assert.ok(early());
  own.changed();
  assert.ok(!early());
  assert.ok(own.asked()());
});

test('a network that swallows what is sent is still given up on', async () => {
  let time = 0, asked = 0;
  const send = createSender({
    fetch: async () => { asked++; time += 6 * 60_000; throw new TypeError('lost'); },
    now: () => time, rest: async ms => { time += ms; }, reachable: async () => false,
  });
  await assert.rejects(send(file('a'), 'ab'), { error: 'network', stop: true });
  assert.ok(asked <= 6, `asked ${asked} times`);
});
