import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';

let t;
before(async () => { t = await setup(); });
after(() => t.close());

test('starts with one tab on the start page, which has the keyboard', async () => {
  assert.deepEqual(t.urls(), [t.startUrl]);
  await waitFor(async () => (await t.tabs.focused())?.page === t.page());
});

test("Chrome's own + button opens a tab, clicking the first one goes back; we follow which is in front", async () => {
  const first = t.tabs.activeId;
  await t.px(291, 20);
  await waitFor(() => t.tabs.entries.size === 2 && t.tabs.activeId !== first);
  await t.px(100, 20);
  await waitFor(() => t.tabs.activeId === first);
  for (const e of t.tabs.entries.values()) if (e.id !== first) await e.page.close();
  await waitFor(() => t.tabs.entries.size === 1 && t.tabs.activeId === first);
});

test('a link that opens a new tab (window.open) puts it in front', async () => {
  await t.tap('#open');
  await waitFor(() => t.tabs.entries.size === 2 && t.page().url().endsWith('?popup'));
});

test('a sixth tab is closed with a notice', async () => {
  while (t.tabs.entries.size < 5) { const n = t.tabs.entries.size; await t.browser.newPage(); await waitFor(() => t.tabs.entries.size === n + 1); }
  await t.browser.newPage().catch(() => {});
  await waitFor(() => t.last('notice'));
  await waitFor(async () => (await t.browser.pages()).length === 5);
});

test("a page is laid out at the phone's own width, though Chrome's window is wider", async () => {
  const size = () => t.page().evaluate('[innerWidth, Math.round(innerWidth * devicePixelRatio), matchMedia("(pointer: coarse)").matches]');
  assert.deepEqual(await size(), [390, 500, true], 'a blank tab'); // the one the test before left in front
  await t.page().goto(`${t.base}/native.html`);
  assert.deepEqual(await size(), [390, 500, true]);
});

test('a site without a phone layout is shown whole, as on a phone; its fields are where they are drawn', async () => {
  await t.page().goto(`${t.base}/desktop.html`);
  await waitFor(async () => (await t.page().evaluate('innerWidth')) === 980);
  const s = 500 / 980, field = await waitFor(() => t.last('editables')?.items.find(i => i.inputType === 'text' && Math.abs(i.x - 100 / 980) < 0.01));
  assert.ok(Math.abs(field.y - (87 + 200 * s) / t.height) < 0.005, `y ${field.y}`);
  await t.page().goto(t.startUrl);
  await waitFor(async () => (await t.page().evaluate('innerWidth')) === 390);
});

test('a resize (rotation) reaches every tab in front, with its own zoom', async () => {
  const width = () => t.page().evaluate('innerWidth');
  t.screen.resize(900, 500);
  t.tabs.setSize({ width: 900, height: 500, zoom: 1 });
  await waitFor(async () => (await width()) === 900);
  t.screen.resize(t.width, t.height);
  t.tabs.setSize({ width: t.width, height: t.height, zoom: 500 / 390 });
  await waitFor(async () => (await width()) === 390);
});
