// What Chrome draws itself, on top of the page: it is in the picture, so it has to react to the people's clicks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, wait, waitFor } from './helpers.js';
import { viewer } from './gpu.js';

let t, v;
before(async () => { t = await setup(); v = await viewer(); t.screen.start({ host: '127.0.0.1', port: v.port }); });
after(async () => { v?.close(); await t?.close(); });
const go = async file => { await t.page().goto(`${t.base}/${file}`); await t.page().bringToFront(); await waitFor(() => t.tabs.focused()); };
const value = sel => t.page().$eval(sel, e => e.value);

for (const [name, at] of [['mouse', 'clickAt'], ['touch', 'tapAt']]) {
  const below = async (sel, dy) => { const p = await t.centerOf(sel); await t[at](p); await wait(1000); await t[at]({ x: p.x, y: p.y + dy / t.height }); }; // Chrome ignores a click on a list that has only just appeared

  test(`an alert's OK button works with the ${name}`, async () => {
    await go('native.html');
    await t[at](await t.centerOf('#alert'));
    await waitFor(async () => !(await t.tabs.focused())); // the page is stopped
    await wait(500);
    await t[at]({ x: 422 / 500, y: 190 / t.height });
    await waitFor(async () => (await t.tabs.focused()) && t.page().evaluate('window.alerted'));
  });
  test(`an autocomplete suggestion can be picked with the ${name}`, async () => {
    await go('native.html');
    await below('#list', 86); // the second row
    await waitFor(async () => (await value('#list')) === 'banana');
  });
  test(`a <select> entry can be picked with the ${name}`, async () => {
    await go('native.html');
    await below('#select', 57);
    await waitFor(async () => (await value('#select')) === 'two');
  });
}

test('Enter closes an alert', async () => {
  await go('native.html');
  await t.click('#alert');
  await waitFor(async () => !(await t.tabs.focused()));
  await wait(500);
  await t.key('Enter');
  await waitFor(async () => (await t.tabs.focused()) && t.page().evaluate('window.alerted'));
});

test("a site's popup window comes to the front, and its own x closes it", async () => {
  await go('native.html');
  const main = t.tabs.activeId;
  await t.click('#popup');
  await waitFor(() => t.tabs.activeId !== main && t.page()?.url().endsWith('/green.html'));
  const n = t.width * t.height * 3;
  await waitFor(async () => { const px = await v.picture(`${t.width}x${t.height}`); return px[n - 2] > 200 && px[n - 3] < 60; });
  await wait(300);
  await t.px(t.width - 18, 10);
  await waitFor(() => t.tabs.entries.size === 1 && t.tabs.activeId === main);
});

test("a login doesn't bring up Chrome's save-password window (it would show the password's length and a reveal button)", async () => {
  await go('native.html');
  await t.page().type('#user', 'user1');
  await t.page().type('#pass', 'pw-12345');
  await t.click('#login');
  await waitFor(() => t.page().url().includes('blank.html'));
  await wait(2000);
  const px = await v.picture(`${t.width}x${t.height}`);
  let covered = 0;
  for (let i = t.width * 90 * 3; i < px.length; i++) if (px[i] < 200) covered++;
  assert.equal(covered, 0, 'something covers the blank page');
});
