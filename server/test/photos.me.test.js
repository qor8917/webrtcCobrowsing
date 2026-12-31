// What /api/me says about the cat photos: only their owner is shown the way to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhoneApi } from '../phone-http.js';
import { openPhotos } from '../photos/setup.js';

const me = async (api, as, cookie) => {
  let body;
  await api({ method: 'GET', url: `/api/me?as=${as}`, headers: { cookie } }, { writeHead() {}, end: b => { body = JSON.parse(b); } });
  return body;
};
const phone = { who: (role, cookie) => (cookie ? { id: cookie } : null), me: () => ({}), cookie: () => 'c' };
const make = photos => createPhoneApi({ phone, isAgent: () => true, publicKey: 'k', origin: () => 'https://x', ...photos && { photos } });

test('me says photos: true to the owner only, and never to a customer', async () => {
  const api = make(cookie => cookie === 'owner');
  assert.equal((await me(api, 'agent', 'owner')).photos, true);
  assert.equal((await me(api, 'agent', 'other')).photos, false);
  assert.equal((await me(api, 'customer', 'owner')).photos, false);
  assert.equal((await me(make(), 'agent', 'owner')).photos, false);
});

test('owns: false with the feature off; on, the account of the owner\'s name', async () => {
  const off = await openPhotos({ owner: ' ', who: () => ({ id: '1', name: '' }) });
  assert.equal(off.owns('c'), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-me-'));
  const on = await openPhotos({ owner: '주인', dir, url: 'http://127.0.0.1:9', model: 'm', busy: () => true,
    who: cookie => ({ id: cookie, name: cookie === 'a' ? '주인' : '남' }) });
  try {
    assert.equal(on.owns('a'), true);
    assert.equal(on.owns('b'), false);
  } finally {
    await on.stop();
    fs.rmSync(dir, { recursive: true });
  }
});

test('owns: a store that cannot be opened shows no way in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-me-')), file = path.join(dir, 'not-a-folder');
  fs.writeFileSync(file, '');
  const broken = await openPhotos({ owner: '주인', dir: file, who: () => ({ id: 'a', name: '주인' }) });
  assert.equal(broken.owns('a'), false);
  fs.rmSync(dir, { recursive: true });
});
