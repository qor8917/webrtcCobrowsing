import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';
import { attachNatives } from '../natives.js';

let t, natives;
before(async () => {
  t = await setup();
  natives = attachNatives(t.tabs, m => t.emitted.push(m));
  await t.page().reload(); // re-run inject on the first page with natives attached
});
after(() => t.close());

const page = () => t.page();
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

test('file input -> filechooser; file-reply sets the file with a safe name', async () => {
  const next = fresh('filechooser');
  await t.tap('#file');
  const f = await waitFor(next);
  assert.equal(f.multiple, false);
  await natives.fileReply({ id: f.id, files: [{ name: '../../a.txt', data: Buffer.from('hello').toString('base64') }] });
  await waitFor(async () => (await page().$eval('#file', e => e.files.length)) === 1);
  assert.deepEqual(await page().$eval('#file', e => [e.files[0].name, e.files[0].size]), ['a.txt', 5]);
});

