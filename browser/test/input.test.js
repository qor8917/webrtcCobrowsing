import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';
import { handleInput } from '../input.js';

let t;
before(async () => { t = await setup({ dpr: 1, width: 360, height: 640 }); });
after(() => t.close());

// a touch drag leaves a fling running; wait for it to stop before resetting the scroll position
async function settleAndReset() {
  let prev = -1;
  await waitFor(async () => { const y = await t.tabs.activePage().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  await t.tabs.activePage().evaluate('scrollTo(0, 0)');
}
const touch = (phase, points) => handleInput(t.tabs.activeCdp(), { type: 'touch', phase, points }, t.viewport);

test('tap clicks a button', async () => {
  const p = await t.centerOf('#btn');
  await touch('start', [{ ...p, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.tabs.activePage().evaluate('window.clicks')) === 1);
});

test('wheel scrolls', async () => {
  await handleInput(t.tabs.activeCdp(), { type: 'wheel', x: 0.5, y: 0.5, dy: 600 }, t.viewport);
  await waitFor(async () => (await t.tabs.activePage().evaluate('scrollY')) > 0);
  await t.tabs.activePage().evaluate('scrollTo(0, 0)');
});

test('touch drag scrolls', async () => {
  await touch('start', [{ x: 0.5, y: 0.8, id: 0 }]);
  for (let y = 0.75; y >= 0.3; y -= 0.05) await touch('move', [{ x: 0.5, y, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.tabs.activePage().evaluate('scrollY')) > 50);
  await settleAndReset();
});

test('Enter submits focused form', async () => {
  const p = await t.centerOf('#q');
  await touch('start', [{ ...p, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.tabs.activePage().evaluate('document.activeElement.id')) === 'q');
  await handleInput(t.tabs.activeCdp(), { type: 'key', key: 'Enter' }, t.viewport);
  await waitFor(async () => (await t.tabs.activePage().evaluate('window.submitted')) === true);
});
