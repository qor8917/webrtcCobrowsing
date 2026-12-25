import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceInfo, normalizePoint, hitEditable, shouldResendDevice, shouldApplyRemoteValue, shouldFollowSelection, keyboardAction, isRoomId, keyboardClosed, pointerPath, keyMods, ownsKeys, touchId, uaMeta, keepInside } from '../lib.js';

test('deviceInfo carries the screen size and the browser identity', () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.deepEqual(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: { userAgent: 'UA' } }),
    { w: 390, h: 844, dpr: 3, ua: 'UA', tz });
  assert.equal(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: { userAgent: 'UA' } }, null, 760).h, 760);
  const nav = { userAgent: 'UA', platform: 'iPhone', languages: ['ko-KR', 'en-US'] };
  assert.deepEqual(deviceInfo({ innerWidth: 390, innerHeight: 844, devicePixelRatio: 3, navigator: nav }, { mobile: true }),
    { w: 390, h: 844, dpr: 3, ua: 'UA', platform: 'iPhone', langs: ['ko-KR', 'en-US'], tz, uaData: { mobile: true } });
});
test('uaMeta keeps only the client-hint fields, with strings filled in', () => {
  assert.equal(uaMeta(undefined), undefined);
  assert.deepEqual(uaMeta({ brands: [], mobile: true, platform: 'Android', model: 'Pixel', formFactors: ['Mobile'] }),
    { brands: [], mobile: true, wow64: false, platform: 'Android', platformVersion: '', architecture: '', model: 'Pixel', bitness: '' });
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
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 390, h: 400 }, true), false); // the keyboard
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 390, h: 812 }), true); // the address bar slid away
  assert.equal(shouldResendDevice({ w: 390, h: 756 }, { w: 390, h: 756 }), false);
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

test('the cursor follows the shared page only once Chrome has placed it, and never while typing here', () => {
  const base = { valueOnly: true, selStart: 2, selEnd: 2, localStart: 5, localEnd: 5, composing: false, lastLocalInput: 0, now: 10000 };
  assert.equal(shouldFollowSelection(base), true);
  // the focus event itself comes before Chrome puts the cursor where the tap was: it always says 0
  assert.equal(shouldFollowSelection({ ...base, valueOnly: undefined, selStart: 0, selEnd: 0 }), false);
  assert.equal(shouldFollowSelection({ ...base, selStart: 5, selEnd: 5 }), false); // already there
  assert.equal(shouldFollowSelection({ ...base, selStart: undefined, selEnd: undefined }), false); // e.g. an email field has none
  assert.equal(shouldFollowSelection({ ...base, composing: true }), false);
  assert.equal(shouldFollowSelection({ ...base, lastLocalInput: 9800 }), false);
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

test('keyMods: CDP modifier bits', () => {
  assert.equal(keyMods({}), 0);
  assert.equal(keyMods({ ctrlKey: true }), 2);
  assert.equal(keyMods({ altKey: true, ctrlKey: true, metaKey: true, shiftKey: true }), 15);
});

test('ownsKeys: local fields and buttons keep their keys, anything else goes to the shared page', () => {
  assert.equal(ownsKeys(null), false);
  assert.equal(ownsKeys({ closest: () => null }), false); // body
  assert.equal(ownsKeys({ closest: () => ({}) }), true); // inside an input/button
});

test('touchId: always 0-9, also for Safari\'s negative identifiers', () => {
  assert.equal(touchId(0), 0);
  assert.equal(touchId(1234567), 7);
  assert.equal(touchId(-3), 7);
  assert.equal(touchId(-1394766431), 9);
});

test('the small picture can be dragged anywhere above the buttons, and no further', () => {
  const tile = { left: 12, top: 12, width: 100, height: 80 }, area = { width: 400, height: 700 };
  assert.deepEqual(keepInside({ x: 50, y: 60 }, tile, area), { x: 50, y: 60 });
  assert.deepEqual(keepInside({ x: -99, y: -99 }, tile, area), { x: -2, y: -2 });
  assert.deepEqual(keepInside({ x: 999, y: 999 }, tile, area), { x: 278, y: 598 });
  assert.deepEqual(keepInside({ x: 5, y: 300 }, tile, { width: 400, height: 60 }), { x: 5, y: -2 }); // no room: top left wins
});
