import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';
import { attachNatives } from '../natives.js';

let t, natives;
before(async () => {
  t = await setup({ dpr: 1, width: 360, height: 640 });
  natives = attachNatives(t.tabs, m => t.emitted.push(m));
  await t.tabs.reload(); // re-run inject on the first page with natives attached
});
after(() => t.close());

const page = () => t.tabs.activePage();
// a tap that opens alert/confirm/prompt doesn't complete until the dialog is answered (the page is blocked), so don't await it
const tapDialog = sel => { t.tap(sel).catch(() => {}); };
const fresh = type => { const n = t.emitted.length; return () => t.emitted.slice(n).findLast(m => m.type === type); };

const getPos = () => page().evaluate(() => new Promise(r => navigator.geolocation.getCurrentPosition(
  p => r([p.coords.latitude, p.coords.longitude]), e => r('error ' + e.code))));

test('location: page asks -> geo-request; the customer refuses -> PERMISSION_DENIED', async () => {
  const next = fresh('geo-request');
  const pos = getPos();
  const g = await waitFor(next);
  assert.equal(g.origin, t.base);
  await natives.geoReply({ id: g.id, ok: false });
  assert.equal(await pos, 'error 1');
});

test('location: the customer allows -> the page reads their position; a later refusal takes it back', async () => {
  let next = fresh('geo-request');
  let pos = getPos();
  await natives.geoReply({ id: (await waitFor(next)).id, ok: true, lat: 37.5665, lng: 126.978, acc: 30 });
  assert.deepEqual(await pos, [37.5665, 126.978]);
  next = fresh('geo-request');
  pos = getPos();
  await natives.geoReply({ id: (await waitFor(next)).id, ok: false });
  assert.equal(await pos, 'error 1');
});

test('alert -> dialog, reply -> dialog-close; duplicate reply ignored', async () => {
  const next = fresh('dialog');
  tapDialog('#alert');
  const d = await waitFor(next);
  assert.equal(d.kind, 'alert');
  assert.equal(d.message, 'hi');
  await natives.dialogReply({ id: d.id, accept: true });
  await natives.dialogReply({ id: d.id, accept: true });
  assert.equal(t.emitted.filter(m => m.type === 'dialog-close' && m.id === d.id).length, 1);
  await waitFor(async () => (await page().evaluate('window.r')) === 'alerted');
});

test('confirm dismiss -> page gets false; prompt text -> page gets text', async () => {
  let next = fresh('dialog');
  tapDialog('#confirm');
  let d = await waitFor(next);
  assert.equal(d.kind, 'confirm');
  await natives.dialogReply({ id: d.id, accept: false });
  await waitFor(async () => (await page().evaluate('window.r')) === false);
  next = fresh('dialog');
  tapDialog('#prompt');
  d = await waitFor(next);
  assert.equal(d.defaultValue, 'def');
  await natives.dialogReply({ id: d.id, accept: true, text: '홍길동' });
  await waitFor(async () => (await page().evaluate('window.r')) === '홍길동');
});

test('dialog in background tab activates that tab first', async () => {
  const first = t.tabs.state().activeId;
  await page().evaluate("setTimeout(() => alert('bg'), 1500)");
  await t.tabs.newTab();
  assert.notEqual(t.tabs.state().activeId, first);
  const next = fresh('dialog');
  const d = await waitFor(next, 8000);
  assert.equal(d.message, 'bg');
  assert.equal(t.tabs.state().activeId, first);
  await natives.dialogReply({ id: d.id, accept: true });
  for (const x of t.tabs.state().tabs) if (x.id !== first) await t.tabs.close(x.id);
});

test('select tap -> pick with options; pick-reply sets value and fires change', async () => {
  const next = fresh('pick');
  await t.tap('#s');
  const p = await waitFor(next);
  assert.equal(p.kind, 'select');
  assert.deepEqual(p.options.map(o => o.value), ['a', 'b', 'c']);
  await natives.pickReply({ id: p.id, value: 'b' });
  assert.equal(await page().$eval('#s', e => e.value), 'b');
  assert.equal(await page().evaluate('window.changed'), true);
  assert.ok(t.emitted.some(m => m.type === 'pick-close' && m.id === p.id));
});

test('date input -> pick kind date', async () => {
  const next = fresh('pick');
  await t.tap('#d');
  const p = await waitFor(next);
  assert.equal(p.kind, 'date');
  await natives.pickReply({ id: p.id, value: '2026-12-10' });
  assert.equal(await page().$eval('#d', e => e.value), '2026-12-10');
});

test('file input -> filechooser; file-reply sets the file with a safe name', async () => {
  const next = fresh('filechooser');
  await t.tap('#file');
  const f = await waitFor(next);
  assert.equal(f.multiple, false);
  await natives.fileReply({ id: f.id, files: [{ name: '../../a.txt', data: Buffer.from('hello').toString('base64') }] });
  await waitFor(async () => (await page().$eval('#file', e => e.files.length)) === 1);
  assert.deepEqual(await page().$eval('#file', e => [e.files[0].name, e.files[0].size]), ['a.txt', 5]);
});

