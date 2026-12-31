import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  assert.deepEqual(worker.state(), { waiting: 3, working: false, aiDown: false });
  await begin();
  assert.deepEqual(worker.state(), { waiting: 3, working: true, aiDown: false });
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
  assert.deepEqual(worker.state(), { waiting: 0, working: false, aiDown: false });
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

for (const error of ['ollama unreachable: ECONNREFUSED', 'ollama 404', 'ollama 500']) {
  test(`AI가 꺼져 있으면 사진을 실패로 만들지 않고 천천히 다시 해 본다: ${error}`, async t => {
    const { worker, asked, states, begin } = setup(t);
    await begin();
    await asked[0].error(error);
    assert.deepEqual(worker.state(), { waiting: 3, working: false, aiDown: true });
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
