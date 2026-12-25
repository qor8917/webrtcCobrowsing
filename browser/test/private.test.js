import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, wait, waitFor } from './helpers.js';

// What the customer types where they asked for it, and passwords, are dots in the picture and closed to the agent.
let t;
before(async () => { t = await setup(); });
after(() => t.close());
const page = () => t.page();
const priv = on => t.input({ type: 'private', on, from: 'customer' });
const text = (value, from = 'customer', more) => t.input({ type: 'text', value, selStart: value.length, selEnd: value.length, from, ...more });
const value = id => page().$eval('#' + id, e => e.value ?? e.textContent);
const focus = async id => { await page().$eval('#' + id, e => { document.activeElement.blur(); e.focus(); }); await waitFor(() => t.last('focus')?.editable); };
const fresh = async () => { t.emitted.length = 0; await page().goto(t.base + '/private.html'); await page().bringToFront(); await wait(300); };
const picture = async () => { await page().evaluate('document.activeElement.blur()'); await wait(80); return page().screenshot({ encoding: 'base64' }); };

for (const id of ['text', 'tel', 'number', 'textarea', 'ce']) test(`${id}: dots in the picture, the real value for the site`, async () => {
  await fresh();
  const look = async v => { await focus(id); await text(v); await waitFor(async () => await value(id) === v); return picture(); };
  assert.notEqual(await look('1234'), await look('9876'), 'readable before');
  await focus(id);
  await priv(true);
  await waitFor(() => t.last('focus').private);
  const a = await look('1234'), b = await look('9876');
  assert.equal(a, b);
  await focus(id);
  await priv(false);
  await waitFor(() => t.last('focus').private === false);
  assert.notEqual(await picture(), b, 'the customer can open it again');
});

test('a password stays dots when the site shows it, until the customer opens it', async () => {
  await fresh();
  await focus('pw');
  assert.equal(t.last('focus').private, true);
  const look = async v => { await focus('pw'); await text(v); await waitFor(async () => await value('pw') === v); return picture(); };
  await page().click('#show');
  assert.equal(await page().$eval('#pw', e => e.type), 'text');
  assert.equal(await look('1234'), await look('9876'));
  await focus('pw');
  await priv(false);
  await waitFor(() => t.last('focus').private === false);
  assert.notEqual(await look('1234'), await look('9876'));
});

test('the site clearing the style does not uncover it', async () => {
  await fresh();
  await focus('text'); await priv(true); await text('1234');
  const style = () => page().$eval('#text', e => getComputedStyle(e).webkitTextSecurity);
  assert.equal(await style(), 'disc');
  await page().$eval('#text', e => { e.removeAttribute('style'); });
  assert.equal(await style(), 'disc');
});

test('reported as private, also among the fields, and what is in it stays in the page; other fields are not', async () => {
  await fresh();
  await focus('text'); await priv(true); await text('1234');
  t.emitted.length = 0; await page().evaluate('window.__cbRescan()');
  const items = await waitFor(() => { const i = t.last('editables').items; return i.some(f => f.inputType === 'text' && f.private) && i; });
  await page().evaluate('window.__cbRescan()'); // as when somebody comes in
  await wait(300);
  assert.ok(!JSON.stringify(t.emitted).includes('1234'));
  assert.equal(t.last('focus').fid, items.find(i => i.inputType === 'text' && i.private).fid, 'the customer page knows it again');
  assert.deepEqual(items.filter(i => i.private).map(i => i.inputType).sort(), ['password', 'text']);
  await focus('open');
  await waitFor(() => t.last('focus').private === false);
});

test('the agent can not type or press keys in it, nor before a customer is there is anything closed', async () => {
  await fresh();
  await focus('text'); await priv(true); await text('1234');
  await text('no', 'agent');
  await t.input({ type: 'key', key: 'a', code: 'KeyA', from: 'agent' });
  await t.input({ type: 'key', key: 'Backspace', code: 'Backspace', from: 'agent' });
  await wait(200);
  assert.equal(await value('text'), '1234');
  await focus('open');
  await text('ok', 'agent');
  await waitFor(async () => await value('open') === 'ok');
  await focus('pw');
  await text('mine', 'agent', { alone: true });
  await waitFor(async () => await value('pw') === 'mine');
});

test('it can not be copied, cut or dragged out', async () => {
  await fresh();
  await focus('text'); await priv(true); await text('1234');
  await page().$eval('#text', e => e.select());
  t.emitted.length = 0;
  const blocked = await page().evaluate(() => ['copy', 'cut', 'dragstart'].map(n => !document.querySelector('#text').dispatchEvent(new Event(n, { bubbles: true, cancelable: true }))));
  assert.deepEqual(blocked, [true, true, true]);
  await focus('ce'); await priv(true); await text('5678');
  await page().evaluate(() => { document.activeElement.blur(); getSelection().selectAllChildren(document.body); });
  await page().evaluate(() => document.body.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true })));
  await wait(150);
  assert.equal(t.last('clipboard'), undefined);
});

// last: Chrome keeps the keyboard for a while after the refused shortcut
test('no developer tools (policy.json: without devtools:// there they open here)', async () => {
  await fresh();
  await t.px(250, 700);
  t.screen.keys([[29, 1], [42, 1], [23, 1], [23, 0], [42, 0], [29, 0]]); // Ctrl+Shift+I as on a real keyboard
  await wait(1500);
  const { targetInfos } = await t.tabs.cdp.send('Target.getTargets', { filter: [{}] });
  assert.deepEqual(targetInfos.filter(i => i.url.startsWith('devtools:')), []);
});
