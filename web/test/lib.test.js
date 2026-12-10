import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceInfo, TOOLBAR_H } from '../lib.js';

test('deviceInfo subtracts toolbar', () => {
  assert.equal(TOOLBAR_H, 88);
  assert.deepEqual(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: { userAgent: 'UA' } }),
    { w: 390, h: 756, dpr: 3, ua: 'UA' });
});
