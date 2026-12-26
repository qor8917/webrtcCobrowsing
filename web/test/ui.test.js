import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { guardBack } from '../ui.js';

test('back in a call: the first press only says so, a second one soon after leaves; later it guards again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let pop, entries = 0; const said = [];
  const win = { history: { pushState() { entries++; }, back() { entries--; pop(); } }, addEventListener: (n, f) => { pop = f; } };
  const press = () => { entries--; if (entries >= 0) pop(); };
  const off = guardBack(t => said.push(t), win);
  press(); assert.equal(said.length, 1); assert.equal(entries, 0, 'the next press goes');
  mock.timers.tick(3000); assert.equal(entries, 1);
  press(); assert.equal(said.length, 2);
  mock.timers.tick(3000);
  await off(); assert.equal(entries, 0, 'nothing left in the way'); assert.equal(said.length, 2);
  mock.timers.reset();
});

test('leaving asks first: only the yes leaves, and asking twice opens one question', async () => {
  const { askLeave } = await import('../ui.js');
  const made = [];
  const node = tag => ({ tag, kids: [], append(...k) { this.kids.push(...k); }, setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; this.onclose?.(); }, remove() { this.gone = true; } });
  const doc = { createElement: t => { const n = node(t); made.push(n); return n; }, body: node('body') };
  let left = 0;
  const ask = askLeave({ title: '끝낼까요?', text: '', yes: '끝내기', no: '계속' }, () => { left++; }, doc);
  const button = t => made.filter(n => n.textContent === t).at(-1), dialogs = () => made.filter(n => n.tag === 'dialog');
  ask(); ask();
  assert.equal(dialogs().length, 1);
  assert.equal(left, 0);
  button('계속').onclick();
  assert.equal(left, 0); assert.ok(dialogs()[0].gone);
  ask(); button('끝내기').onclick();
  assert.equal(left, 1);
});

test('a call from the list ends on the list: everything closed first, and only then away', async () => {
  const { endCall } = await import('../ui.js');
  const log = [], win = { location: { replace: u => log.push(u) } };
  const part = name => ({ send: m => log.push(m.type), close: () => log.push(name) });
  await endCall({ sock: part('sock'), channel: part('channel'), call: part('call'), unguard: async () => { log.push('guard'); }, go: 'phone.html?as=agent&over=me' }, win);
  assert.deepEqual(log, ['leave', 'sock', 'channel', 'call', 'guard', 'phone.html?as=agent&over=me']);
});

test('no camera: what to do about it, in plain words and never the browser\'s own', async () => {
  const { cameraTrouble } = await import('../ui.js');
  const said = name => cameraTrouble(Object.assign(new Error('Permission denied by system'), { name }));
  assert.match(said('NotAllowedError'), /허용/);
  assert.match(said('NotFoundError'), /찾지 못했어요/);
  assert.match(said('NotReadableError'), /다른 앱/);
  for (const n of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'Whatever']) assert.doesNotMatch(said(n), /[A-Za-z]/);
});

test('a notice stays long enough to be read', async () => {
  const { readingTime } = await import('../ui.js');
  assert.equal(readingTime('짧은 말'), 3000);
  assert.ok(readingTime('가'.repeat(60)) >= 6000);
  assert.ok(readingTime('가'.repeat(900)) <= 10000);
});
