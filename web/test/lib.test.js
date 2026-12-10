import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceInfo, TOOLBAR_H, normalizePoint, hitEditable, shouldResendDevice } from '../lib.js';

test('deviceInfo subtracts toolbar', () => {
  assert.equal(TOOLBAR_H, 88);
  assert.deepEqual(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: { userAgent: 'UA' } }),
    { w: 390, h: 756, dpr: 3, ua: 'UA' });
});

test('normalizePoint clamps to 0..1', () => {
  const rect = { left: 10, top: 20, width: 200, height: 400 };
  assert.deepEqual(normalizePoint(110, 220, rect), { x: 0.5, y: 0.5 });
  assert.deepEqual(normalizePoint(0, 1000, rect), { x: 0, y: 1 });
});

test('hitEditable', () => {
  const items = [{ x: 0.1, y: 0.1, w: 0.8, h: 0.05, inputType: 'search', value: '' }];
  assert.equal(hitEditable(items, 0.5, 0.12), items[0]);
  assert.equal(hitEditable(items, 0.5, 0.5), null);
  assert.equal(hitEditable([], 0.5, 0.5), null);
});
test('keyboard (height-only change) does not resend device', () => {
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 390, h: 400 }), false);
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 756, h: 302 }), true);
  assert.equal(shouldResendDevice(null, { w: 390, h: 756 }), true);
});
