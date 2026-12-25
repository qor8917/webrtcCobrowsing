import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, wait, waitFor } from './helpers.js';

let t;
before(async () => { t = await setup(); });
after(() => t.close());

const page = () => t.page();

test('editables reported normalized; password value hidden', async () => {
  const ev = await waitFor(() => { const m = t.last('editables'); return m?.items.length >= 6 && m; });
  const types = ev.items.map(i => i.inputType).sort();
  assert.deepEqual(types, ['address', 'contenteditable', 'password', 'search', 'text', 'textarea']);
  assert.equal(ev.items.find(i => i.inputType === 'password').value, undefined);
  for (const i of ev.items) assert.ok(i.x >= 0 && i.y >= 0 && i.x + i.w <= 1.0001 && i.y + i.h <= 1.0001, JSON.stringify(i));
  const name = ev.items.find(i => i.inputType === 'text');
  const c = await t.centerOf('#name');
  assert.ok(Math.abs(name.x + name.w / 2 - c.x) < 0.01 && Math.abs(name.y + name.h / 2 - c.y) < 0.01);
});

test('editables follow scrolling', async () => {
  const before = t.last('editables').items.find(i => i.inputType === 'text').y;
  await page().evaluate('scrollTo(0, 80)');
  await waitFor(() => t.last('editables').items.find(i => i.inputType === 'text')?.y < before - 0.05);
  await page().evaluate('scrollTo(0, 0)');
});

test('tap on input emits focus editable', async () => {
  await t.tap('#name');
  const f = await waitFor(() => { const m = t.last('focus'); return m?.editable && m; });
  assert.equal(f.inputType, 'text');
});

test('text sets value, fires input event, sets selection', async () => {
  await t.input({ type: 'text', value: '보험 상품', selStart: 5, selEnd: 5 });
  assert.equal(await page().$eval('#name', e => e.value), '보험 상품');
  assert.ok((await page().evaluate('window.inputEvents')) >= 1);
  assert.equal(await page().$eval('#name', e => e.selectionStart), 5);
});

test('a remote edit to the focused field is reported as focus with the new value', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await t.input({ type: 'text', value: '상담사 입력', selStart: 6, selEnd: 6 });
  const f = await waitFor(() => { const m = t.last('focus'); return m?.value === '상담사 입력' && m; });
  assert.equal(f.inputType, 'text');
});

test('focus on password never carries the value', async () => {
  await t.tap('#pw');
  const f = await waitFor(() => { const m = t.last('focus'); return m?.inputType === 'password' && m; });
  assert.equal(f.value, undefined);
});

test('text works in contenteditable', async () => {
  await t.tap('#ce');
  await waitFor(() => t.last('focus')?.inputType === 'contenteditable');
  await t.input({ type: 'text', value: '안녕', selStart: 2, selEnd: 2 });
  assert.equal(await page().$eval('#ce', e => e.textContent), '안녕');
});

test('tapping a non-editable emits focus editable:false', async () => {
  await t.tap('#long');
  await waitFor(() => t.last('focus')?.editable === false);
});

test('a new document reports no focused field (Enter submitted a search, the keyboard must close)', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await page().reload({ waitUntil: 'load' });
  await waitFor(() => t.last('focus')?.editable === false);
});

const key = (k, code, mods = 0) => t.input({ type: 'key', key: k, code, mods });

test('Ctrl+A then Backspace clears the field (shortcuts reach the page)', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await t.input({ type: 'text', value: '지울 글자', selStart: 5, selEnd: 5 });
  await key('a', 'KeyA', 2);
  await key('Backspace', 'Backspace');
  assert.equal(await page().$eval('#name', e => e.value), '');
});

test('a selection made in the field is reported, so the client deletes the same range', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await t.input({ type: 'text', value: 'abcdef', selStart: 6, selEnd: 6 });
  await page().$eval('#name', e => e.setSelectionRange(1, 3));
  await waitFor(() => { const m = t.last('focus'); return m?.selStart === 1 && m.selEnd === 3; });
});

test('a selection-only text message selects without a fake input event', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await t.input({ type: 'text', value: 'abcdef', selStart: 6, selEnd: 6 });
  const before = await page().evaluate('window.inputEvents');
  await t.input({ type: 'text', value: 'abcdef', selStart: 0, selEnd: 6 });
  assert.equal(await page().evaluate('window.inputEvents'), before);
  assert.deepEqual(await page().$eval('#name', e => [e.selectionStart, e.selectionEnd]), [0, 6]);
});

test('Ctrl+C on page text hands it to the client', async () => {
  await t.tap('#long');
  await waitFor(() => t.last('focus')?.editable === false);
  await page().evaluate("getSelection().selectAllChildren(document.getElementById('sel'))");
  await key('c', 'KeyC', 2);
  const m = await waitFor(() => t.last('clipboard'));
  assert.equal(m.text, 'select these words');
  await page().evaluate('getSelection().removeAllRanges()');
});

// ---- Chrome's own address bar
const address = () => { const i = t.last('editables').items.find(x => x.inputType === 'address'); return { x: i.x + i.w / 2, y: i.y + i.h / 2 }; };
const goTyped = async value => { await t.tapAt(address()); await waitFor(async () => !(await t.tabs.focused())); await t.text(value); await t.key('Enter'); };

test('Korean typed into the address bar arrives, letter by letter as a phone sends it', async () => {
  await t.tapAt(address());
  await waitFor(async () => !(await t.tabs.focused()));
  for (const v of ['127', '127.0', `${t.base}/page.html?`, `${t.base}/page.html?하`, `${t.base}/page.html?한`, `${t.base}/page.html?한글`]) await t.text(v);
  await t.key('Enter');
  await waitFor(() => decodeURI(page().url()).endsWith('?한글'));
});

test('real keys work in the address bar (a PC without an open typing field)', async () => {
  await t.clickAt(address());
  await waitFor(async () => !(await t.tabs.focused()));
  await t.key('a', 'KeyA', 2);
  for (const c of t.base.slice(7)) await t.key(c, c === '.' ? 'Period' : c === ':' ? 'Semicolon' : 'Digit' + c, c === ':' ? 8 : 0);
  for (const c of '/green.html') await t.key(c, c === '/' ? 'Slash' : c === '.' ? 'Period' : 'Key' + c.toUpperCase());
  await t.key('Enter');
  await waitFor(() => page().url().endsWith('/green.html'));
});

test("the container's files and developer tools can't be opened from the address bar", async () => {
  for (const u of ['file:///etc/passwd', 'view-source:file:///etc/passwd', 'devtools://devtools/bundled/inspector.html']) {
    await goTyped(`${t.base}/blank.html`);
    await waitFor(() => page().url().endsWith('/blank.html'));
    await goTyped(u);
    await waitFor(() => page().url().startsWith('chrome-error:'));
    await wait(200);
    assert.doesNotMatch(await page().evaluate('document.documentElement.innerText'), /root:/);
  }
});
