import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceInfo, TOOLBAR_H, normalizePoint, hitEditable, shouldResendDevice, shouldApplyRemoteValue, keyboardAction, isRoomId, keyboardClosed, pointerPath } from '../lib.js';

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

test('remote value applies only when the local user is idle and not composing', () => {
  const base = { composing: false, lastLocalInput: 0, now: 1000, remote: 'b', local: 'a', inputType: 'text' };
  assert.equal(shouldApplyRemoteValue(base), true);
  assert.equal(shouldApplyRemoteValue({ ...base, composing: true }), false);
  assert.equal(shouldApplyRemoteValue({ ...base, lastLocalInput: 700 }), false);   // typed 300ms ago
  assert.equal(shouldApplyRemoteValue({ ...base, lastLocalInput: 400 }), true);    // 600ms ago
  assert.equal(shouldApplyRemoteValue({ ...base, remote: 'a' }), false);
  assert.equal(shouldApplyRemoteValue({ ...base, inputType: 'password' }), false);
  assert.equal(shouldApplyRemoteValue({ ...base, remote: undefined }), false);
});

test('a value-only update never grabs focus; a real focus opens (agent) or offers (customer) the keyboard', () => {
  assert.equal(keyboardAction({ role: 'agent', hiddenFocused: false, valueOnly: true }), 'none');
  assert.equal(keyboardAction({ role: 'customer', hiddenFocused: false, valueOnly: true }), 'none');
  assert.equal(keyboardAction({ role: 'agent', hiddenFocused: false, valueOnly: false }), 'open');
  assert.equal(keyboardAction({ role: 'customer', hiddenFocused: false, valueOnly: false }), 'button');
  assert.equal(keyboardAction({ role: 'agent', hiddenFocused: true, valueOnly: true }), 'sync');
});

test('isRoomId matches the server rule and rejects a link pasted twice', () => {
  assert.equal(isRoomId('c5448f0a'), true);
  assert.equal(isRoomId('c5448f0ahttps://192.168.0.85:8443/customer.html?room=c5448f0a'), false);
  assert.equal(isRoomId(null), false);
  assert.equal(isRoomId(''), false);
});

test('keyboardClosed: the visual viewport grew back by a keyboard height', () => {
  assert.equal(keyboardClosed(400, 740), true);   // keyboard went down
  assert.equal(keyboardClosed(740, 400), false);  // keyboard came up
  assert.equal(keyboardClosed(400, 440), false);  // URL bar / suggestion strip, not the keyboard
});

test('a PC mouse is a real mouse on both sides (drag selects text); other pointers are a finger', () => {
  assert.equal(pointerPath('customer', 'mouse'), 'mouse'); // customer link opened on a PC
  assert.equal(pointerPath('agent', 'mouse'), 'mouse');
  assert.equal(pointerPath('agent', 'touch'), 'finger'); // touchscreen laptop
  assert.equal(pointerPath('agent', 'pen'), 'finger');
  assert.equal(pointerPath('customer', 'touch'), null); // the phone's touch listeners send it, not twice
});
