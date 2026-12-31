import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { initPhotos } from '../photo-view.js';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

// as much of a page as the view touches
let active = null;
function node(tag) {
  const classes = new Set(), props = {};
  const n = { tag, kids: [], attrs: {}, hidden: false, textContent: '', offsetHeight: 64, scrollTop: 0, value: '',
    append(...k) { n.kids.push(...k); }, replaceChildren(...k) { for (const x of n.kids) if (x.contains?.(active)) active = null; n.kids = k; }, get children() { return n.kids; },
    insertBefore(k, ref) { if (n.kids.includes(k)) { n.kids.splice(n.kids.indexOf(k), 1); if (k.contains(active)) active = null; } n.kids.splice(ref ? n.kids.indexOf(ref) : n.kids.length, 0, k); k.parent = n; },
    remove() { if (n.contains(active)) active = null; n.parent?.kids.splice(n.parent.kids.indexOf(n), 1); }, contains: x => x !== null && (x === n || n.kids.some(k => k.contains?.(x))),
    getContext: () => ({ drawImage(img) { n.drawn = img; } }),
    setAttribute(k, v) { n.attrs[k] = String(v); }, getAttribute: k => n.attrs[k] ?? null, removeAttribute(k) { delete n.attrs[k]; if (k === 'src') n.src = ''; },
    querySelector: s => n.kids.find(k => `.${k.className}` === s) ?? null,
    focus() { active = n; n.onfocus?.({}); }, blur() { if (active === n) active = null; }, get focused() { return active === n; }, selected: 0, select() { n.selected++; }, click() { n.onclick?.({}); },
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c)) },
    style: { setProperty: (k, v) => { props[k] = v; }, removeProperty: k => { delete props[k]; }, props } };
  return n;
}
function setup({ coarse = false, CloseWatcher } = {}) {
  active = null;
  const made = [], doc = { body: node('body'), get activeElement() { return active ?? doc.body; }, createElement: t => { const n = node(t); made.push(n); return n; } };
  const byId = Object.fromEntries(['photo', 'settings'].map(id => [id, node('button')]));
  byId.photo.hidden = true; byId.photo.append(Object.assign(node('span'), { className: 'icon' }));
  const view = { height: 800, offsetTop: 0, scale: 1, on: {}, addEventListener(k, f) { this.on[k] = f; } };
  const win = { innerHeight: 800, visualViewport: view, matchMedia: () => ({ matches: coarse }), addEventListener() {}, CloseWatcher };
  const sent = [], toasts = [], sizes = [];
  const photos = initPhotos({ $: id => byId[id] ?? null, small: { set: (what, on) => sizes.push([what, on]) }, send: m => sent.push(m), room: 'r 1', showToast: t => toasts.push(t), doc, win });
  const texts = n => [n.hidden ? '' : n.textContent, ...(n.hidden ? [] : n.kids.flatMap(k => (typeof k === 'string' ? k : texts(k))))].flat().filter(Boolean);
  const find = f => made.find(f);
  const s = { photos, sent, toasts, sizes, made, doc, view, win, button: byId.photo, byId,
    input: find(n => n.tag === 'input'), form: find(n => n.tag === 'form'), section: find(n => n.id === 'photos'), line: find(n => n.id === 'photo-say'),
    says: () => texts(s.section).join('|'), tiles: () => made.filter(n => n.className === 'photo-tile' && find(g => g.className === 'photos-grid').kids.includes(n)),
    press: label => find(n => !n.hidden && n.onclick && (n.textContent === label || n.attrs['aria-label'] === label)).onclick({}),
    ask: text => { s.input.value = text; s.form.onsubmit({ preventDefault() {} }); } };
  return s;
}
const result = (more = {}) => ({ type: 'photo-result', exact: true, more: false, open: null, chips: [{ key: 'cats:나비', label: '나비' }], items: [{ id: 3, takenOn: '2025-12-25' }, { id: 1, takenOn: null }], ...more });
const ready = o => { const s = setup(o); s.photos.onMessage({ type: 'photo-ready' }); return s; };

test('photo-ready 전에는 [사진] 버튼이 없다', () => {
  const s = setup(), get = m => { s.photos.onMessage(m); return s.button.hidden; };
  assert.equal(s.button.hidden, true);
  assert.equal(get({ type: 'joined', peerPresent: true }), true);
  assert.equal(get({ type: 'photo-ready' }), false);
  assert.equal(get({ type: 'joined', peerPresent: true }), false, 'the same call after a cut');
  assert.equal(get({ type: 'peer-left' }), true);
  get({ type: 'photo-ready' });
  assert.equal(get({ type: 'peer-joined' }), true, 'whoever came may be another agent');
  get({ type: 'photo-ready' });
  assert.equal(get({ type: 'joined', peerPresent: false }), true);
  get({ type: 'photo-ready' }); s.button.onclick();
  assert.deepEqual([get({ type: 'photo-off' }), s.form.hidden], [true, true], 'another agent took the place');
});

test('버튼을 누르면 입력칸이 나오고, 빈 글은 보내지 않는다', () => {
  const s = ready();
  assert.equal(s.form.hidden, true);
  s.button.onclick();
  assert.deepEqual([s.form.hidden, s.input.focused, s.input.placeholder, s.input.maxLength], [false, true, '어떤 사진을 찾을까요?', 200]);
  assert.ok(s.doc.body.classList.contains('photo-asking'), 'the buttons make room');
  for (const t of ['', '  ']) s.ask(t);
  assert.deepEqual(s.sent, []);
  s.ask(' 나비 하품 ');
  assert.deepEqual(s.sent, [{ type: 'photo-ask', text: '나비 하품' }]);
  s.press('통화 버튼 보기');
  assert.deepEqual([s.form.hidden, s.doc.body.classList.contains('photo-asking')], [true, false]);
});

test('한글 조합 중의 엔터로는 보내지 않는다', () => {
  const s = ready();
  s.button.onclick();
  const enter = more => { let stopped = false; s.input.onkeydown({ key: 'Enter', preventDefault() { stopped = true; }, ...more }); return stopped; };
  assert.equal(enter({ isComposing: true, keyCode: 229 }), true);
  assert.equal(enter({ isComposing: false, keyCode: 229 }), true, 'Safari says so only by the number');
  assert.equal(enter({ isComposing: true }), true);
  assert.equal(enter({ isComposing: false, keyCode: 13 }), false);
  assert.equal(enter({ isComposing: true, keyCode: 13 }), false, 'the search key of a phone, which has no other Enter');
  assert.deepEqual(s.sent, []);
});

test('보낸 뒤 폰에서는 키보드를 내리고 PC에서는 그대로 둔다', () => {
  for (const coarse of [true, false]) {
    const s = ready({ coarse });
    s.button.onclick(); s.ask('나비');
    assert.equal(s.input.focused, !coarse);
    assert.equal(s.input.value, '나비', 'a question that fails need not be written again');
  }
});

test('결과가 오면 상대 얼굴이 작아지고 닫으면 돌아온다', () => {
  const s = ready();
  s.photos.onMessage({ type: 'photo-busy' });
  assert.deepEqual([s.line.textContent, s.sizes], ['찾고 있어요', []]);
  s.photos.onMessage(result());
  assert.deepEqual([s.sizes, s.section.hidden, s.line.textContent], [[['photos', true]], false, '']);
  s.photos.onMessage({ type: 'photo-closed' });
  assert.deepEqual([s.sizes.at(-1), s.section.hidden], [['photos', false], true]);
  s.photos.onMessage(result());
  s.press('사진 닫기');
  assert.deepEqual([s.sent, s.sizes.at(-1)], [[{ type: 'photo-close' }], ['photos', false]]);
});

test('상대가 닫거나 다시 접속해도 쓰고 있던 질문은 남는다', () => {
  const s = ready();
  s.button.onclick(); s.input.value = '까미 식';
  s.photos.onMessage(result());
  for (const m of [{ type: 'photo-closed' }, { type: 'joined', peerPresent: true }, { type: 'photo-ready' }]) s.photos.onMessage(m);
  assert.deepEqual([s.form.hidden, s.input.value], [false, '까미 식']);
});

test('photo-open을 받으면 상대가 눌러도 크게 보인다', () => {
  const s = ready(), big = s.made.find(n => n.className === 'photos-big');
  s.photos.onMessage(result());
  assert.equal(big.hidden, true);
  s.photos.onMessage(result({ open: 3 }));
  assert.equal(big.hidden, false);
  assert.equal(big.kids[0].src, '/photos/media/3?room=r%201&size=large');
  assert.match(s.says(), /2025년 12월 25일/);
  s.press('목록으로');
  assert.deepEqual([s.sent.at(-1), big.hidden], [{ type: 'photo-open', id: null }, true]);
  s.tiles()[1].onclick();
  assert.deepEqual([s.sent.at(-1), big.hidden], [{ type: 'photo-open', id: 1 }, true], 'both see it when the server says so');
});

test('조건, 비슷함, 없음, 더 보기', () => {
  const s = ready();
  s.photos.onMessage(result({ exact: false, more: true }));
  assert.match(s.says(), /딱 맞는 사진은 없어요\. 비슷한 사진이에요/);
  s.press('나비 조건 빼기');
  s.press('더 보기');
  assert.deepEqual(s.sent, [{ type: 'photo-drop', key: 'cats:나비' }, { type: 'photo-more' }]);
  s.photos.onMessage(result({ exact: false, items: [] }));
  assert.match(s.says(), /맞는 사진이 없어요/);
  assert.doesNotMatch(s.says(), /비슷한|더 보기/);
  s.photos.onMessage(result());
  assert.doesNotMatch(s.says(), /없어요/);
});

test('너무 많으면 더 자세히 묻게 한다', () => {
  const s = ready();
  s.photos.onMessage(result({ tooMany: true }));
  assert.match(s.says(), /사진이 많아요\. 더 자세히 물어보면 찾기 쉬워요/);
  s.photos.onMessage(result({ tooMany: false }));
  assert.doesNotMatch(s.says(), /많아요/);
});

test('받은 사진은 다시 받지 않고, 못 받은 것은 다음 결과에서 다시 받는다', () => {
  const s = ready();
  s.photos.onMessage(result());
  const before = s.tiles(), [one, two] = before.map(t => t.kids[0]);
  assert.equal(one.src, '/photos/media/3?room=r%201&size=thumb');
  one.src = two.src = 'loaded'; two.onerror();
  s.photos.onMessage(result({ items: [{ id: 3, takenOn: null }, { id: 1, takenOn: null }, { id: 9, takenOn: null }] }));
  assert.deepEqual(s.tiles().slice(0, 2), before);
  assert.deepEqual([one.src, two.src], ['loaded', '/photos/media/1?room=r%201&size=thumb']);
});

test('안내 문구는 잠시 뒤 사라지고, 앞 질문을 찾는 중이면 그 말로 돌아간다', () => {
  const s = ready();
  for (const [reason, words] of [['empty', '아직 올린 사진이 없어요'], ['down', '지금은 사진을 찾을 수 없어요'], ['sharing', '화면 공유를 끝내면 사진을 볼 수 있어요']]) {
    s.photos.onMessage({ type: 'photo-busy' });
    s.photos.onMessage({ type: 'photo-error', reason });
    assert.equal(s.line.textContent, words);
    mock.timers.tick(10_000);
    assert.equal(s.line.textContent, '');
  }
  s.photos.onMessage({ type: 'photo-busy' });
  s.photos.onMessage({ type: 'photo-error', reason: 'busy' });
  assert.equal(s.line.textContent, '앞 질문을 아직 찾고 있어요');
  mock.timers.tick(10_000);
  assert.equal(s.line.textContent, '찾고 있어요');
});

test('공유 중에는 버튼이 안내만 하고, 공유가 시작되면 모두 닫힌다', () => {
  const s = ready();
  s.doc.body.classList.add('full');
  s.button.onclick();
  assert.deepEqual([s.form.hidden, s.toasts], [true, ['화면 공유를 끝내면 사진을 볼 수 있어요']]);
  s.doc.body.classList.remove('full');
  for (const start of [() => s.photos.onSharing(true), () => s.photos.onMessage({ type: 'peer-screen', on: true })]) {
    s.button.onclick(); s.photos.onMessage(result()); s.photos.onMessage({ type: 'photo-busy' });
    start();
    assert.deepEqual([s.form.hidden, s.section.hidden, s.line.textContent, s.sizes.at(-1)], [true, true, '', ['photos', false]]);
    s.photos.onSharing(false);
  }
});

test('키보드가 올라오면 입력칸이 그 위로 가고, 닫으면 자리를 돌려준다', () => {
  const s = ready();
  s.button.onclick();
  assert.deepEqual(s.doc.body.style.props, { '--vt': '0px', '--kb': '0px', '--foot': '64px' });
  s.view.height = 480; s.view.offsetTop = 20; s.view.on.resize();
  assert.deepEqual(s.doc.body.style.props, { '--vt': '20px', '--kb': '300px', '--foot': '64px' });
  s.view.scale = 2; s.view.on.scroll();
  assert.equal(s.doc.body.style.props['--kb'], '0px', 'zoomed in is no keyboard');
  s.press('통화 버튼 보기');
  assert.deepEqual(s.doc.body.style.props, {});
});

test('뒤로 가기는 큰 사진, 목록, 입력칸을 하나씩 닫고 그다음에야 통화의 것이다', () => {
  const s = ready();
  assert.equal(s.photos.back(), false);
  s.button.onclick();
  assert.deepEqual([s.photos.back(), s.form.hidden, s.photos.back()], [true, true, false]);
  s.photos.onMessage(result({ open: 3 }));
  assert.equal(s.photos.back(), true);
  assert.deepEqual([s.sent.at(-1), s.section.hidden], [{ type: 'photo-open', id: null }, false]);
  assert.equal(s.photos.back(), true);
  assert.deepEqual([s.sent.at(-1), s.section.hidden], [{ type: 'photo-close' }, true]);
  assert.equal(s.photos.back(), false);
});

test('브라우저가 뒤로 가기를 알려 주면 방문 기록 대신 그것으로 닫는다', () => {
  const all = [];
  class CloseWatcher { constructor() { all.push(this); } destroy() { this.gone = true; } }
  const s = ready({ CloseWatcher });
  s.photos.onMessage(result({ open: 3 }));
  s.photos.onMessage(result({ open: 3 }));
  assert.equal(all.length, 1);
  all[0].onclose();
  assert.equal(all.length, 2, 'the list is still open');
  all[1].onclose();
  assert.deepEqual([all.length, s.section.hidden], [2, true]);
  s.button.onclick(); s.press('통화 버튼 보기');
  assert.equal(all[2].gone, true);
});

test('사진 쪽이 고장 나도 통화 화면은 그대로다', t => {
  t.mock.method(console, 'error', () => {});
  const none = initPhotos({ $: () => null, doc: {}, win: {} });
  none.onMessage({ type: 'photo-result' }); none.onSharing(true); none.end();
  assert.equal(none.back(), false);
  const s = ready();
  assert.doesNotThrow(() => s.photos.onMessage({ type: 'photo-result' }));
});

test('보낸 뒤 다시 쓰면 앞 질문을 바꾸고, 쓰던 글은 고칠 수 있다', () => {
  const s = ready({ coarse: true }), { input } = s;
  // a tap: the browser puts the cursor where it was, after the focus
  const tap = () => { input.onpointerdown({}); if (active !== input) input.focus(); const n = input.selected; input.onclick({}); mock.timers.tick(1); return input.selected > n; };
  s.button.onclick();
  input.value = '나비 하'; input.oninput({});
  assert.equal(tap(), false, 'still being written');
  input.blur();
  assert.equal(tap(), false, 'nothing sent yet');
  s.ask('나비 하품');
  assert.equal(tap(), true, 'the next letter replaces it');
  assert.equal(tap(), false, 'a second tap puts the cursor');
  input.value = '나비 하푸'; input.oninput({}); input.blur();
  assert.equal(tap(), false, 'being written again');
  const pc = ready(), before = pc.input.selected;
  pc.button.onclick(); pc.ask('나비');
  assert.equal(pc.input.selected, before + 1, 'the focus stays: at once');
  assert.equal(pc.input.value, '나비');
  const click = () => { const n = pc.input.selected; pc.input.onpointerdown({}); pc.input.onclick({}); mock.timers.tick(1); return pc.input.selected > n; };
  assert.deepEqual([click(), click()], [true, false], 'a click in the field that kept the focus');
});

test('통화가 끝나면 모두 닫혀 뒤로 가기가 통화의 것이 된다', () => {
  let gone = 0;
  class CloseWatcher { destroy() { gone++; } }
  const s = ready({ CloseWatcher });
  s.button.onclick(); s.photos.onMessage(result({ open: 3 }));
  s.photos.end();
  assert.deepEqual([s.section.hidden, s.form.hidden, gone, s.photos.back(), s.sent], [true, true, 1, false, []]);
});

test('내 화면을 보여 주는 동안에도 공유 중이다', () => {
  const s = ready();
  s.photos.onSharing(true);
  s.button.onclick();
  assert.deepEqual([s.form.hidden, s.toasts.length], [true, 1]);
  s.photos.onSharing(false);
  s.button.onclick();
  assert.equal(s.form.hidden, false);
});

test('큰 사진이 올 때까지 작은 사진을 보여 주고, 못 받으면 말만 남긴다', () => {
  const s = ready(), [picture, small, lost] = s.made.find(n => n.className === 'photos-big').kids;
  s.photos.onMessage(result());
  Object.assign(s.tiles()[0].kids[0], { naturalWidth: 40, naturalHeight: 30 });
  s.photos.onMessage(result({ open: 3 }));
  assert.deepEqual([small.hidden, small.width, small.drawn, lost.textContent], [false, 40, s.tiles()[0].kids[0], '']);
  picture.onload();
  assert.deepEqual([small.hidden, picture.hidden], [true, false]);
  s.photos.onMessage(result({ open: 1 }));
  assert.equal(small.hidden, true, 'its small one has not come either');
  picture.onerror();
  assert.deepEqual([picture.hidden, small.hidden, lost.textContent], [true, true, '사진을 불러오지 못했어요']);
  s.photos.onMessage(result({ open: 1 }));
  assert.deepEqual([picture.hidden, lost.textContent], [false, ''], 'asked for again');
});

test('초점: 큰 사진은 목록으로, 닫으면 그 사진으로, 쓰는 중이면 그대로', () => {
  const s = ready(), back = s.made.find(n => n.className === 'photos-back'), more = s.made.find(n => n.className === 'photos-more');
  s.photos.onMessage(result({ more: true }));
  const [one, two] = s.tiles();
  one.focus(); one.onclick();
  s.photos.onMessage(result({ open: 3, more: true }));
  assert.equal(active, back);
  s.photos.onMessage(result({ more: true }));
  assert.equal(active, one);
  two.focus();
  s.photos.onMessage(result({ items: [...result().items, { id: 9, takenOn: null }, { id: 10, takenOn: null }] }));
  assert.equal(active, two, 'the other one asked for more');
  s.photos.onMessage(result({ more: true }));
  more.focus();
  s.photos.onMessage(result({ items: [...result().items, { id: 9, takenOn: null }] }));
  assert.equal(active, s.tiles()[2], 'the button is gone: the first new one');
  s.button.onclick();
  s.photos.onMessage(result({ open: 1 }));
  assert.equal(active, s.input);
  s.photos.onMessage(result());
  assert.equal(active, s.input);
});

test('아직 분석 중이면 그렇다고 말한다', () => {
  const s = ready();
  s.photos.onMessage({ type: 'photo-error', reason: 'analysing' });
  assert.equal(s.line.textContent, '아직 사진을 분석하고 있어요');
});
