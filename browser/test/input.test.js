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

test('a slow drag that arrives in a network burst does not fling the page far', async () => {
  // finger moved 320px over 600ms on the phone (t = ms on the phone's clock), but all events arrive at once
  const t_cdp = () => t.tabs.activeCdp();
  const t0 = 50_000;
  await handleInput(t_cdp(), { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.8, id: 0 }], t: t0 }, t.viewport);
  for (let i = 1; i <= 10; i++)
    await handleInput(t_cdp(), { type: 'touch', phase: 'move', points: [{ x: 0.5, y: 0.8 - i * 0.05, id: 0 }], t: t0 + i * 60 }, t.viewport);
  await handleInput(t_cdp(), { type: 'touch', phase: 'end', points: [], t: t0 + 660 }, t.viewport);
  let prev = -1, y = 0;
  await waitFor(async () => { y = await t.tabs.activePage().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  assert.ok(y > 200 && y < 480, `scrolled ${y}px for a 320px drag`);
  await t.tabs.activePage().evaluate('scrollTo(0, 0)');
});

test('a fast flick still flings', async () => {
  const t0 = 90_000;
  const cdp = t.tabs.activeCdp();
  await handleInput(cdp, { type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.8, id: 0 }], t: t0 }, t.viewport);
  for (let i = 1; i <= 5; i++)
    await handleInput(cdp, { type: 'touch', phase: 'move', points: [{ x: 0.5, y: 0.8 - i * 0.06, id: 0 }], t: t0 + i * 12 }, t.viewport);
  await handleInput(cdp, { type: 'touch', phase: 'end', points: [], t: t0 + 72 }, t.viewport);
  let prev = -1, y = 0;
  await waitFor(async () => { y = await t.tabs.activePage().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  assert.ok(y > 400, `a 192px flick in 60ms should coast; scrolled ${y}px`);
  await t.tabs.activePage().evaluate('scrollTo(0, 0)');
});

test('Enter submits focused form', async () => {
  const p = await t.centerOf('#q');
  await touch('start', [{ ...p, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.tabs.activePage().evaluate('document.activeElement.id')) === 'q');
  await handleInput(t.tabs.activeCdp(), { type: 'key', key: 'Enter' }, t.viewport);
  await waitFor(async () => (await t.tabs.activePage().evaluate('window.submitted')) === true);
});

test('mouse drag selects text (a PC mouse acts as a mouse, not a finger)', async () => {
  const r = await t.tabs.activePage().$eval('#sel', e => { e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, y: b.top + b.height / 2 }; });
  const at = x => ({ x: x / t.viewport.width, y: r.y / t.viewport.height });
  const mouse = (phase, p, clicks) => handleInput(t.tabs.activeCdp(), { type: 'mouse', phase, ...p, ...(clicks && { clicks }) }, t.viewport);
  await mouse('down', at(r.l + 2), 1);
  for (let x = r.l + 20; x < r.r - 2; x += 20) await mouse('move', at(x));
  await mouse('up', at(r.r - 2));
  await waitFor(async () => (await t.tabs.activePage().evaluate('getSelection().toString()')).includes('these'));
  await t.tabs.activePage().evaluate('getSelection().removeAllRanges(); scrollTo(0, 0)');
});

test('mouse click clicks a button', async () => {
  const p = await t.centerOf('#btn');
  const before = await t.tabs.activePage().evaluate('window.clicks || 0');
  await handleInput(t.tabs.activeCdp(), { type: 'mouse', phase: 'down', ...p, clicks: 1 }, t.viewport);
  await handleInput(t.tabs.activeCdp(), { type: 'mouse', phase: 'up', ...p, clicks: 1 }, t.viewport);
  await waitFor(async () => (await t.tabs.activePage().evaluate('window.clicks')) === before + 1);
});
