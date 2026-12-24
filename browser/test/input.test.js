import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';

let t;
before(async () => { t = await setup(); });
after(() => t.close());

// a touch drag leaves a fling running; wait for it to stop before resetting the scroll position
async function settleAndReset() {
  let prev = -1;
  await waitFor(async () => { const y = await t.page().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  await t.page().evaluate('scrollTo(0, 0)');
}
const touch = (phase, points) => t.input({ type: 'touch', phase, points });

test('tap clicks a button', async () => {
  const p = await t.centerOf('#btn');
  await touch('start', [{ ...p, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.page().evaluate('window.clicks')) === 1);
});

test('wheel scrolls', async () => {
  await t.input({ type: 'wheel', x: 0.5, y: 0.5, dy: 600 });
  await waitFor(async () => (await t.page().evaluate('scrollY')) > 200);
  await t.input({ type: 'wheel', x: 0.5, y: 0.5, dy: -5000 });
  await waitFor(async () => (await t.page().evaluate('scrollY')) === 0);
});

test('touch drag scrolls', async () => {
  await touch('start', [{ x: 0.5, y: 0.8, id: 0 }]);
  for (let y = 0.75; y >= 0.3; y -= 0.05) await touch('move', [{ x: 0.5, y, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.page().evaluate('scrollY')) > 50);
  await settleAndReset();
});

test('a slow drag that arrives in a network burst does not fling the page far', async () => {
  // finger moved 430px over 600ms on the phone (t = ms on the phone's clock), but all events arrive at once
  const t0 = 50_000;
  await t.input({ type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.8, id: 0 }], t: t0 });
  for (let i = 1; i <= 10; i++)
    await t.input({ type: 'touch', phase: 'move', points: [{ x: 0.5, y: 0.8 - i * 0.05, id: 0 }], t: t0 + i * 60 });
  await t.input({ type: 'touch', phase: 'end', points: [], t: t0 + 660 });
  let prev = -1, y = 0;
  await waitFor(async () => { y = await t.page().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  assert.ok(y > 280 && y < 520, `scrolled ${y}px for a 430px drag`);
  await t.page().evaluate('scrollTo(0, 0)');
});

test('a fast flick still flings', async () => {
  const t0 = 90_000;
  await t.input({ type: 'touch', phase: 'start', points: [{ x: 0.5, y: 0.8, id: 0 }], t: t0 });
  for (let i = 1; i <= 5; i++)
    await t.input({ type: 'touch', phase: 'move', points: [{ x: 0.5, y: 0.8 - i * 0.06, id: 0 }], t: t0 + i * 12 });
  await t.input({ type: 'touch', phase: 'end', points: [], t: t0 + 72 });
  let prev = -1, y = 0;
  await waitFor(async () => { y = await t.page().evaluate('scrollY'); const same = y === prev; prev = y; await new Promise(r => setTimeout(r, 150)); return same; });
  assert.ok(y > 400, `a 258px flick in 60ms should coast; scrolled ${y}px`);
  await t.page().evaluate('scrollTo(0, 0)');
});

test('Enter submits focused form', async () => {
  const p = await t.centerOf('#q');
  await touch('start', [{ ...p, id: 0 }]);
  await touch('end', []);
  await waitFor(async () => (await t.page().evaluate('document.activeElement.id')) === 'q');
  await t.input({ type: 'key', key: 'Enter' });
  await waitFor(async () => (await t.page().evaluate('window.submitted')) === true);
});

test('mouse drag selects text (a PC mouse acts as a mouse, not a finger)', async () => {
  const c = await t.centerOf('#sel');
  const r = await t.page().$eval('#sel', e => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right }; });
  const at = x => ({ x: x / t.width, y: c.y });
  const mouse = (phase, p, clicks) => t.input({ type: 'mouse', phase, ...p, ...(clicks && { clicks }) });
  await mouse('down', at(r.l + 2), 1);
  for (let x = r.l + 20; x < r.r - 2; x += 20) await mouse('move', at(x));
  await mouse('up', at(r.r - 2));
  await waitFor(async () => (await t.page().evaluate('getSelection().toString()')).includes('these'));
  await t.page().evaluate('getSelection().removeAllRanges(); scrollTo(0, 0)');
});

test('mouse click clicks a button', async () => {
  const p = await t.centerOf('#btn');
  const before = await t.page().evaluate('window.clicks || 0');
  await t.input({ type: 'mouse', phase: 'down', ...p, clicks: 1 });
  await t.input({ type: 'mouse', phase: 'up', ...p, clicks: 1 });
  await waitFor(async () => (await t.page().evaluate('window.clicks')) === before + 1);
});

test('Ctrl+click reaches the page with Ctrl held, and Ctrl is let go afterwards', async () => {
  await t.page().evaluate("window.ctrl = []; document.getElementById('btn').addEventListener('click', e => ctrl.push(e.ctrlKey))");
  const p = await t.centerOf('#btn');
  for (const mods of [2, 0]) for (const phase of ['down', 'up']) await t.input({ type: 'mouse', phase, ...p, clicks: 1, mods });
  await waitFor(async () => (await t.page().evaluate('ctrl.length')) === 2);
  assert.deepEqual(await t.page().evaluate('ctrl'), [true, false]);
});
