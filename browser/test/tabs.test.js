import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor, pixel, isRed } from './helpers.js';
import { skip as noGpu } from './gpu.js';

let t;
before(async () => { t = await setup({ dpr: 2, width: 360, height: 640 }); });
after(() => t.close());

const titles = () => t.tabs.state().tabs;

test('starts with one tab and emits state', async () => {
  await waitFor(() => t.last('state')?.tabs.length === 1 && t.last('state').tabs[0].title === 'fixture');
  assert.equal(t.last('state').activeId, t.last('state').tabs[0].id);
  assert.equal(t.tabs.state().tabs[0].url, t.startUrl);
});

test('page renders in top-left WxH*dpr region of the screen', { skip: !noGpu && 'x11grab: the CPU image only' }, async () => {
  await t.tabs.setViewport(300, 400);
  await t.tabs.go(t.startUrl + '?red');
  await waitFor(async () => isRed(await pixel(596, 796)), 5000);
  assert.ok(!isRed(await pixel(610, 10)), 'right of region must not be page');
  assert.ok(!isRed(await pixel(10, 810)), 'below region must not be page');
  await t.tabs.setViewport(360, 640);
  await t.tabs.go(t.startUrl);
});

test('go and back', async () => {
  await t.tabs.go(t.startUrl + '?b');
  assert.ok(titles()[0].url.endsWith('?b'));
  await t.tabs.back();
  await waitFor(() => t.tabs.state().tabs[0].url === t.startUrl);
});

test('window.open creates and activates a tab', async () => {
  await t.tabs.activePage().click('#open');
  await waitFor(() => titles().some(x => x.url.endsWith('?popup') && x.id === t.tabs.state().activeId));
  assert.equal(titles().length, 2);
});

test('newTab activates; concurrent + at 4 tabs yields exactly 5', async () => {
  const id = await t.tabs.newTab();
  assert.equal(t.tabs.state().activeId, id);
  await t.tabs.newTab();                                    // 4 tabs
  await Promise.all([t.tabs.newTab(), t.tabs.newTab()]);
  assert.equal(titles().length, 5);
  assert.ok(t.emitted.some(m => m.type === 'notice'));
});

test('window.open beyond 5 tabs is closed with a notice', async () => {
  const before = t.emitted.filter(m => m.type === 'notice').length;
  await t.tabs.activePage().click('#open');
  await waitFor(() => t.emitted.filter(m => m.type === 'notice').length > before);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(titles().length, 5);
});

test('activate switches the active tab', async () => {
  const first = titles()[0].id;
  await t.tabs.activate(first);
  assert.equal(t.tabs.state().activeId, first);
  assert.equal(t.last('state').activeId, first);
});

test('setViewport applies to all tabs (rotation)', async () => {
  await t.tabs.newTab();
  await t.tabs.setViewport(640, 300);
  for (const p of await t.browser.pages()) assert.equal(await p.evaluate('innerWidth'), 640);
  await t.tabs.setViewport(360, 640);
});

test('closing last tab opens start tab', async () => {
  for (const { id } of [...titles()]) await t.tabs.close(id);
  await waitFor(() => titles().length === 1);
  assert.equal(titles()[0].url, t.startUrl);
  assert.equal(t.tabs.state().activeId, titles()[0].id);
});
