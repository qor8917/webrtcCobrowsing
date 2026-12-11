import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';
import { handleInput } from '../input.js';

let t;
before(async () => { t = await setup({ dpr: 1, width: 360, height: 640 }); });
after(() => t.close());

const page = () => t.tabs.activePage();

test('editables reported normalized; password value hidden', async () => {
  const ev = await waitFor(() => { const m = t.last('editables'); return m?.items.length >= 5 && m; });
  const types = ev.items.map(i => i.inputType).sort();
  assert.deepEqual(types, ['contenteditable', 'password', 'search', 'text', 'textarea']);
  assert.equal(ev.items.find(i => i.inputType === 'password').value, '');
  for (const i of ev.items) assert.ok(i.x >= 0 && i.y >= 0 && i.x + i.w <= 1.0001 && i.y + i.h <= 1.0001, JSON.stringify(i));
  const name = ev.items.find(i => i.inputType === 'text');
  const c = await t.centerOf('#name');
  assert.ok(Math.abs(name.x + name.w / 2 - c.x) < 0.01 && Math.abs(name.y + name.h / 2 - c.y) < 0.01);
});

test('editables follow scrolling', async () => {
  const before = t.last('editables').items.find(i => i.inputType === 'text').y;
  await page().evaluate('scrollTo(0, 40)');
  await waitFor(() => t.last('editables').items.find(i => i.inputType === 'text')?.y < before - 0.05);
  await page().evaluate('scrollTo(0, 0)');
});

test('tap on input emits focus editable', async () => {
  await t.tap('#name');
  const f = await waitFor(() => { const m = t.last('focus'); return m?.editable && m; });
  assert.equal(f.inputType, 'text');
});

test('text sets value, fires input event, sets selection', async () => {
  await handleInput(t.tabs.activeCdp(), { type: 'text', value: '보험 상품', selStart: 5, selEnd: 5 }, t.viewport);
  assert.equal(await page().$eval('#name', e => e.value), '보험 상품');
  assert.ok((await page().evaluate('window.inputEvents')) >= 1);
  assert.equal(await page().$eval('#name', e => e.selectionStart), 5);
});

test('a remote edit to the focused field is reported as focus with the new value', async () => {
  await t.tap('#name');
  await waitFor(() => t.last('focus')?.editable);
  await handleInput(t.tabs.activeCdp(), { type: 'text', value: '상담사 입력', selStart: 6, selEnd: 6 }, t.viewport);
  const f = await waitFor(() => { const m = t.last('focus'); return m?.value === '상담사 입력' && m; });
  assert.equal(f.inputType, 'text');
});

test('focus on password never carries the value', async () => {
  await t.tap('#pw');
  const f = await waitFor(() => { const m = t.last('focus'); return m?.inputType === 'password' && m; });
  assert.equal(f.value, '');
});

test('text works in contenteditable', async () => {
  await t.tap('#ce');
  await waitFor(() => t.last('focus')?.inputType === 'contenteditable');
  await handleInput(t.tabs.activeCdp(), { type: 'text', value: '안녕', selStart: 2, selEnd: 2 }, t.viewport);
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
