import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { guardBack } from '../ui.js';

test('back in a call: the first press only says so, a second one soon after leaves; later it guards again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let pop, entries = 0; const said = [];
  const win = { history: { pushState() { entries++; }, back() { entries--; pop(); } }, addEventListener: (n, f) => { pop = f; } };
  const press = () => { entries--; if (entries >= 0) pop(); };
  const off = guardBack(t => said.push(t), undefined, win);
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

test('a call opened from the list goes back to that list when it ends: no second one on top of it', async () => {
  const { endCall, openCall } = await import('../ui.js');
  const log = [], saved = {}, part = { send() {}, close() {} };
  const win = { sessionStorage: saved, setTimeout: () => {}, history: { back: () => log.push('back') }, location: { href: '', pathname: '/customer.html', search: '?room=r1&phone=1', replace: u => log.push(u) } };
  const end = () => endCall({ sock: part, channel: part, go: 'phone.html?as=customer&over=other' }, win);
  openCall('/customer.html?room=r1&phone=1', win);
  assert.equal(win.location.href, '/customer.html?room=r1&phone=1');
  await end();
  assert.deepEqual([log, saved.over], [['back'], 'other']);
  win.location.search = '?room=r2&phone=1'; // this one was opened by the ringing: there is no list under it
  await end();
  assert.equal(log[1], 'phone.html?as=customer&over=other');
});

test('our app asks the call page what the back button does: a warning first, then the list', () => {
  const said = [], log = [];
  const win = { history: { pushState() {}, back() { win.pop(); } }, addEventListener: (n, f) => { win.pop = f; }, location: { replace: u => log.push(u) } };
  mock.timers.enable({ apis: ['setTimeout'] });
  guardBack(t => said.push(t), 'phone.html?as=agent', win);
  assert.equal(win.cobrowseBack(), 'stay');
  assert.deepEqual([said.length, log], [1, []]);
  assert.equal(win.cobrowseBack(), 'stay');
  assert.deepEqual(log, ['phone.html?as=agent']);
  mock.timers.reset();
});

// back from another app the camera is reported off, and a second later on again: on the same connection, so nothing else shows the face
test('their face, hidden while they have no camera, is seen again with it; never without a picture', async () => {
  const { createFace } = await import('../ui.js');
  const classes = new Set(['live']);
  let tracks = ['v'];
  const remote = { classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) }, get srcObject() { return tracks && { getVideoTracks: () => tracks }; } };
  const face = createFace(remote);
  face(true);
  assert.ok(classes.has('live'));
  face(false); face(false);
  assert.ok(!classes.has('live'));
  face(true);
  assert.ok(classes.has('live'));
  for (tracks of [[], null]) { classes.add('live'); face(false); face(true); assert.ok(!classes.has('live')); }
  tracks = ['v']; face(true);
  assert.ok(!classes.has('live'), 'only what was hidden here');
});

test('back with something open in the call closes that, in the browser and in our app, and says nothing of leaving', () => {
  const said = [], log = [];
  let entries = 0, open = 2;
  const win = { history: { pushState() { entries++; }, back() { entries--; win.pop(); } }, addEventListener: (n, f) => { win.pop = f; }, location: { replace: u => log.push(u) } };
  mock.timers.enable({ apis: ['setTimeout'] });
  guardBack(t => said.push(t), 'phone.html?as=agent', win, () => open > 0 && Boolean(open--));
  win.history.back();
  assert.deepEqual([open, entries, said.length], [1, 1, 0]);
  assert.equal(win.cobrowseBack(), 'stay');
  assert.deepEqual([open, entries, said.length], [0, 1, 0]);
  win.cobrowseBack();
  assert.deepEqual([said.length, log], [1, []]);
  mock.timers.reset();
});

test('while the photos show, the small picture stands in its own place and cannot be dragged; then it is back where it was', async t => {
  const { initSmall } = await import('../ui.js');
  const props = {}, classes = () => { const c = new Set(); return { contains: x => c.has(x), toggle: (x, on = !c.has(x)) => (on ? c.add(x) : c.delete(x)), add: x => c.add(x), remove: x => c.delete(x) }; };
  const body = { classList: classes(), style: { setProperty: (k, v) => { props[k] = v; } } };
  const at = () => (body.classList.contains('photos') ? [0, 0] : ['--dx', '--dy'].map(k => parseFloat(props[k] ?? 0)));
  const make = rect => ({ on: {}, classList: classes(), attrs: {}, addEventListener(k, f) { this.on[k] = f; }, setPointerCapture() {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute: () => 'false', querySelector: () => ({}), getBoundingClientRect: rect });
  const picture = () => { const [x, y] = at(); return { left: 12 + x, top: 12 + y, width: 96, height: 72 }; };
  const nodes = { local: make(picture), remote: make(picture), bar: make(() => ({ top: 560 })), more: make(picture), settings: make(picture) };
  nodes.remote.classList.add('live');
  const saved = {}, window_ = { document: { body }, addEventListener() {}, innerWidth: 360, innerHeight: 640 };
  for (const [k, v] of Object.entries(window_)) { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
  t.after(() => { for (const k of Object.keys(window_)) if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; });
  const small = initSmall({ $: id => nodes[id] });
  const drag = (el, x, y) => { el.on.pointerdown({ clientX: 50, clientY: 50, pointerId: 1, preventDefault() {} }); el.on.pointermove({ clientX: 50 + x, clientY: 50 + y }); el.on.pointerup({}); };
  drag(nodes.local, 230, 5);
  assert.deepEqual(at(), [230, 5]);
  small.set('photos', true);
  drag(nodes.remote, 200, 100); drag(nodes.local, 200, 100);
  nodes.remote.on.resize();
  small.set('photos', false);
  assert.deepEqual(at(), [230, 5]);
});
