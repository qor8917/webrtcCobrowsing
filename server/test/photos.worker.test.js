import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../photos/store.js';
import { createWorker } from '../photos/worker.js';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
const pass = async ms => { mock.timers.tick(ms); await settle(); };
const memoOf = (...names) => ({ cats: names.map(name => ({ name, action: '잠', posture: '식빵', face: '', note: '' })), place: '', note: '' });

// a real store in a folder of its own; the "pictures" are only bytes, the worker does not look into them
function setup(t, { photos = 3, cats = ['나비'], wrap = s => s } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-'));
  const store = createStore(join(dir, 'photos'));
  store.saveCats(cats.map(name => ({ name })));
  for (let i = 1; i <= photos; i++) store.add(Buffer.from(`original ${i}`), { ext: 'jpg', takenOn: null, large: Buffer.from(`large ${i}`), thumb: Buffer.from('t') });
  const asked = [], call = { on: false };
  const ai = {
    describe(jpeg, handed) {
      const { promise, resolve, reject } = deferred();
      asked.push({ jpeg: String(jpeg), cats: handed.map(c => c.name), answer: (m = memoOf('나비')) => (resolve(m), settle()), error: m => (reject(new Error(m)), settle()) });
      return promise;
    },
  };
  const worker = createWorker({ store: wrap(store), ai, busy: () => call.on, everyMs: 3000 });
  t.after(() => { worker.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const states = () => store.all().map(p => p.state);
  const begin = async () => { worker.start(); await pass(0); };
  return { dir, store, worker, asked, call, states, begin };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

test('한 번에 한 장씩, 남은 것을 모두 분석한다', async t => {
  const logs = t.mock.method(console, 'log', () => {});
  const { worker, asked, states, begin } = setup(t);
  assert.deepEqual(worker.state(), { waiting: 3, working: false, aiDown: false, stuck: false });
  await begin();
  assert.deepEqual(worker.state(), { waiting: 3, working: true, aiDown: false, stuck: false });
  for (let i = 1; i <= 3; i++) {
    worker.poke();
    await pass(60_000);
    assert.equal(asked.length, i, 'never two at a time');
    assert.equal(asked[i - 1].jpeg, `large ${i}`);
    assert.deepEqual(asked[i - 1].cats, ['나비']);
    await asked[i - 1].answer();
    await pass(3000);
  }
  assert.deepEqual(states(), ['done', 'done', 'done']);
  assert.deepEqual(worker.state(), { waiting: 0, working: false, aiDown: false, stuck: false });
  assert.equal(asked.length, 3);
  assert.equal(logs.mock.callCount(), 3);
  assert.match(logs.mock.calls[0].arguments.join(' '), /^photo analysed 1 \d+ms$/);
});

test('poke 하면 기다리지 않고 바로 시작한다', async t => {
  const { store, worker, asked, begin } = setup(t, { photos: 0 });
  worker.poke();
  await pass(0);
  await begin();
  store.add(Buffer.from('new'), { ext: 'jpg', takenOn: null, large: Buffer.from('large'), thumb: Buffer.from('t') });
  worker.poke(); worker.poke();
  await pass(0);
  assert.equal(asked.length, 1);
});

test('통화가 시작되면 하던 한 장만 마치고 멈추고, 끝나면 이어서 한다', async t => {
  const { worker, asked, call, states, begin } = setup(t);
  await begin();
  call.on = true;
  await asked[0].answer();
  worker.poke();
  await pass(0);
  await pass(60_000);
  assert.equal(asked.length, 1);
  assert.deepEqual(states(), ['done', 'waiting', 'waiting']);
  call.on = false;
  await pass(3000);
  assert.equal(asked.length, 2);
});

test('고양이가 하나도 없으면 분석하지 않는다', async t => {
  const { store, asked, begin } = setup(t, { cats: [] });
  await begin();
  await pass(60_000);
  assert.equal(asked.length, 0);
  store.saveCats([{ name: '나비' }]);
  await pass(3000);
  assert.equal(asked.length, 1);
});

test('답이 틀리면 그 사진만 실패로 두고 다음으로 간다', async t => {
  const { worker, asked, states, begin } = setup(t);
  await begin();
  await asked[0].error('ollama bad answer');
  await pass(3000);
  assert.equal(asked[1].jpeg, 'large 2');
  assert.deepEqual(states(), ['failed', 'waiting', 'waiting']);
  assert.equal(worker.state().aiDown, false);
});

for (const error of ['ollama unreachable: ECONNREFUSED', 'ollama 404', 'ollama 503']) {
  test(`AI가 꺼져 있으면 사진을 실패로 만들지 않고 천천히 다시 해 본다: ${error}`, async t => {
    const { worker, asked, states, begin } = setup(t);
    await begin();
    await asked[0].error(error);
    assert.deepEqual(worker.state(), { waiting: 3, working: false, aiDown: true, stuck: false });
    await pass(29_999);
    assert.equal(asked.length, 1);
    await pass(1);
    assert.equal(asked[1].jpeg, 'large 1');
    await asked[1].answer();
    assert.deepEqual(states(), ['done', 'waiting', 'waiting']);
    assert.equal(worker.state().aiDown, false);
  });
}

test('시간 초과는 한 번 더 해 보고, 잇따라 두 번이면 실패로 둔다', async t => {
  const { asked, states, begin } = setup(t, { photos: 2 });
  await begin();
  await asked[0].error('ollama timeout');
  assert.deepEqual(states(), ['waiting', 'waiting']);
  await pass(3000);
  assert.equal(asked[1].jpeg, 'large 1');
  await asked[1].error('ollama timeout');
  assert.deepEqual(states(), ['failed', 'waiting']);
  await pass(3000);
  await asked[2].error('ollama timeout'); // the next photo starts its own count
  assert.deepEqual(states(), ['failed', 'waiting']);
});

test('사이에 다른 일이 있으면 시간 초과를 다시 처음부터 센다', async t => {
  const { asked, states, begin } = setup(t, { photos: 1 });
  await begin();
  await asked[0].error('ollama timeout');
  await pass(3000);
  await asked[1].error('ollama unreachable: ECONNREFUSED');
  await pass(30_000);
  await asked[2].error('ollama timeout');
  assert.deepEqual(states(), ['waiting']);
});

test('분석하는 사이에 지운 사진은 되살아나지 않는다', async t => {
  const { store, worker, asked, begin } = setup(t, { photos: 2 });
  await begin();
  store.remove(1);
  worker.poke();
  await pass(0);
  assert.equal(asked.length, 1, 'the model is still busy with the removed one');
  await asked[0].answer();
  assert.deepEqual(store.all().map(p => p.id), [2]);
  await pass(0);
  assert.equal(asked[1].jpeg, 'large 2');
});

test('파일이 없는 사진은 실패로 두고 다음으로 간다', async t => {
  const { dir, asked, states, begin } = setup(t, { photos: 2 });
  rmSync(join(dir, 'photos', 'large', '1.jpg'));
  await begin();
  assert.deepEqual(states(), ['failed', 'waiting']);
  await pass(3000);
  assert.equal(asked[0].jpeg, 'large 2');
});

test('목록에서 오류가 나도 멈추지 않고, 내준 사진은 돌려놓는다', async t => {
  for (const method of ['cats', 'next', 'file', 'setMemo']) {
    let broken = true;
    const { asked, states, begin, worker } = setup(t, { photos: 1, wrap: s => ({ ...s, [method]: (...a) => {
      if (broken) { broken = false; throw new Error('disk'); }
      return s[method](...a);
    } }) });
    await begin();
    if (method === 'setMemo') await asked[0].answer();
    await pass(30_000);
    await asked.at(-1).answer();
    assert.deepEqual(states(), ['done'], method);
    worker.stop();
  }
});

test('받을 수 없는 메모는 그 사진을 실패로 둔다', async t => {
  const { asked, states, begin } = setup(t, { photos: 2 });
  await begin();
  await asked[0].answer({ cats: null });
  assert.deepEqual(states(), ['failed', 'waiting']);
  await pass(3000);
  assert.equal(asked.length, 2);
});

test('stop 하면 하던 한 장은 마치고, 더는 시작하지 않는다', async t => {
  const { worker, asked, states, begin } = setup(t);
  await begin();
  let stopped = false;
  const done = worker.stop().then(() => { stopped = true; });
  worker.poke();
  await pass(0);
  assert.equal(stopped, false);
  await asked[0].answer();
  await done;
  await pass(60_000);
  assert.equal(asked.length, 1);
  assert.deepEqual(states(), ['done', 'waiting', 'waiting']);
});

test('하던 중에 stop 하고 다시 start 해도 한 장씩이다', async t => {
  const { worker, asked, begin } = setup(t);
  await begin();
  worker.stop();
  worker.start();
  await pass(60_000);
  assert.equal(asked.length, 1);
  await asked[0].answer();
  await pass(3000);
  assert.equal(asked.length, 2);
});

for (const error of ['ollama 400', 'ollama 413', 'ollama 422']) {
  test(`그 사진 때문인 오류는 그 사진만 실패로 둔다: ${error}`, async t => {
    const { worker, asked, states, begin } = setup(t);
    await begin();
    await asked[0].error(error);
    assert.deepEqual(states(), ['failed', 'waiting', 'waiting']);
    assert.equal(worker.state().aiDown, false);
    await pass(3000);
    assert.equal(asked[1].jpeg, 'large 2');
  });
}

// waits out the slow retry and says which photo was sent
const nextAsked = async (asked, n) => { await pass(30_000); assert.equal(asked.length, n + 1); return asked[n].jpeg; };

test('500을 받은 사진은 다른 것 뒤로 가고, 다른 사진이 된 뒤에도 500이면 실패로 둔다', async t => {
  const { asked, states, begin } = setup(t);
  await begin();
  await asked[0].error('ollama 500');
  assert.deepEqual(states(), ['waiting', 'waiting', 'waiting']);
  await pass(29_999);
  assert.equal(asked.length, 1, 'slowly');
  await pass(1);
  assert.equal(asked[1].jpeg, 'large 2');
  await asked[1].answer();
  await pass(3000);
  assert.equal(asked[2].jpeg, 'large 3');
  await asked[2].answer();
  await pass(3000);
  assert.equal(asked[3].jpeg, 'large 1');
  await asked[3].error('ollama 502');
  assert.deepEqual(states(), ['failed', 'done', 'done']);
});

test('기다리는 것이 하나뿐이면 다섯 번째 500에 실패로 둔다', async t => {
  const { asked, states, begin } = setup(t, { photos: 1 });
  await begin();
  for (let i = 0; i < 4; i++) {
    await asked[i].error('ollama 500');
    assert.deepEqual(states(), ['waiting'], `${i + 1}`);
    await nextAsked(asked, i + 1);
  }
  await asked[4].error('ollama 500');
  assert.deepEqual(states(), ['failed']);
});

test('모든 사진이 500인 동안에는 아무것도 실패로 두지 않는다', async t => {
  const { asked, states, begin } = setup(t);
  await begin();
  const sent = [asked[0].jpeg];
  for (let i = 0; i < 18; i++) {
    await asked[i].error('ollama 500');
    sent.push(await nextAsked(asked, i + 1));
  }
  assert.deepEqual(states(), ['waiting', 'waiting', 'waiting']);
  assert.deepEqual(sent.slice(0, 6), ['large 1', 'large 2', 'large 3', 'large 1', 'large 2', 'large 3']);
  for (let i = 18; i < 21; i++) { await asked[i].answer(); await pass(3000); }
  assert.deepEqual(states(), ['done', 'done', 'done']);
});

test('사진 파일을 읽지 못하면 그 사진만 실패로 둔다', async t => {
  const { dir, asked, states, begin } = setup(t, { photos: 2 });
  rmSync(join(dir, 'photos', 'large', '1.jpg'));
  mkdirSync(join(dir, 'photos', 'large', '1.jpg')); // EISDIR
  await begin();
  assert.deepEqual(states(), ['failed', 'waiting']);
  await pass(3000);
  assert.equal(asked[0].jpeg, 'large 2');
});

const diskError = () => { throw Object.assign(new Error('secret words'), { code: 'SQLITE_FULL' }); };

test('목록이 계속 오류를 내면 stuck 이라고 알리고 한 번만 적는다', async t => {
  const logs = t.mock.method(console, 'log', () => {});
  let broken = true;
  const made = setup(t, { photos: 1, wrap: s => ({ ...s,
    next: (...a) => broken ? diskError() : s.next(...a), waiting: () => broken ? diskError() : s.waiting() }) });
  const { worker, asked, call, begin } = made;
  await begin();
  for (let i = 0; i < 3; i++) await pass(30_000);
  assert.equal(worker.state().stuck, true);
  assert.deepEqual(logs.mock.calls.map(c => c.arguments.join(' ')), ['photo analysis stuck SQLITE_FULL']);
  call.on = true;
  await pass(30_000);
  assert.equal(worker.state().stuck, true, 'a turn during a call tells nothing about the store');
  call.on = false;
  broken = false;
  await pass(3000);
  await asked[0].answer();
  assert.equal(worker.state().stuck, false);
});

for (const [method, finish, state] of [['setMemo', a => a.answer(), 'done'], ['fail', a => a.error('ollama bad answer'), 'failed']]) {
  test(`적지 못한 결과는 들고 있다가 적기만 다시 한다: ${method}`, async t => {
    const logs = t.mock.method(console, 'log', () => {});
    let broken = true;
    const { worker, asked, states, call, begin } = setup(t, { photos: 2, wrap: s => ({ ...s,
      [method]: (...a) => broken ? diskError() : s[method](...a) }) });
    await begin();
    await finish(asked[0]);
    for (let i = 0; i < 4; i++) await pass(30_000);
    assert.equal(asked.length, 1);
    assert.equal(worker.state().stuck, true);
    assert.deepEqual(states(), ['waiting', 'waiting']);
    call.on = true; // writing needs no graphics card
    broken = false;
    await pass(30_000);
    assert.deepEqual(states(), [state, 'waiting']);
    assert.equal(worker.state().stuck, false);
    assert.equal(asked.length, 1);
    assert.equal(logs.mock.calls.filter(c => c.arguments[0].startsWith('photo analysed')).length, method === 'setMemo' ? 1 : 0);
  });
}

test('기다리는 것이 없으면 aiDown 이 아니다', async t => {
  const { store, worker, asked, begin } = setup(t, { photos: 1 });
  await begin();
  await asked[0].error('ollama unreachable: ECONNREFUSED');
  store.remove(1);
  assert.equal(worker.state().aiDown, false);
  await pass(30_000);
  store.add(Buffer.from('new'), { ext: 'jpg', takenOn: null, large: Buffer.from('large'), thumb: Buffer.from('t') });
  assert.equal(worker.state().aiDown, false, 'not asked yet');
});

test('분석하는 사이에 지웠거나 고친 사진은 분석했다고 적지 않고, 고친 메모가 남는다', async t => {
  const logs = t.mock.method(console, 'log', () => {});
  const { store, asked, begin } = setup(t, { photos: 2 });
  await begin();
  store.edit(1, { memo: memoOf('모름') });
  await asked[0].answer();
  assert.deepEqual(store.get(1).memo, memoOf('모름'));
  await pass(3000);
  store.remove(2);
  await asked[1].answer();
  assert.equal(logs.mock.callCount(), 0);
});

test('분석하는 사이에 다시 시키면 한 번 더 분석한다', async t => {
  const { store, asked, begin } = setup(t, { photos: 1 });
  await begin();
  store.again(1);
  await asked[0].answer();
  await pass(3000);
  assert.equal(asked.length, 2);
  await asked[1].answer();
  await pass(3000);
  assert.equal(asked.length, 2);
});

test('분석하는 중에 poke 하면 다음 것을 바로 시작한다', async t => {
  const { worker, asked, begin } = setup(t);
  await begin();
  worker.poke();
  await asked[0].answer();
  await pass(0);
  assert.equal(asked.length, 2);
});

test('실패하는 중에 poke 하면 한 번만 바로 다시 해 본다', async t => {
  const { worker, asked, begin } = setup(t);
  await begin();
  worker.poke();
  await asked[0].error('ollama unreachable: ECONNREFUSED');
  await pass(0);
  assert.equal(asked.length, 2);
  await asked[1].error('ollama unreachable: ECONNREFUSED');
  await pass(0);
  await pass(29_999);
  assert.equal(asked.length, 2);
  await pass(1);
  assert.equal(asked.length, 3);
});
