import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateClient, parseClientMessage, FORWARD_TYPES } from '../protocol.js';

test('join requires valid room and role', () => {
  assert.equal(validateClient({ type: 'join', room: 'abc-123', role: 'agent' }, null), true);
  assert.equal(validateClient({ type: 'join', room: 'r', role: 'agent', resume: true }, null), true);
  assert.equal(validateClient({ type: 'join', room: 'r', role: 'agent', resume: 'y' }, null), false);
  assert.equal(validateClient({ type: 'join', room: 'a b', role: 'agent' }, null), false);
  assert.equal(validateClient({ type: 'join', room: 'abc', role: 'admin' }, null), false);
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [] }, null), false);
});
test('role-restricted messages', () => {
  assert.equal(validateClient({ type: 'share-start' }, 'customer'), false);
  assert.equal(validateClient({ type: 'share-start' }, 'agent'), true);
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'agent'), false);
});
test('device ranges', () => {
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'customer'), true);
  assert.equal(validateClient({ type: 'device', w: NaN, h: 756, dpr: 3, ua: 'x' }, 'customer'), false);
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 0, ua: 'x' }, 'customer'), false);
});
test('touch points normalized and limited', () => {
  const p = (x, y, id = 0) => ({ x, y, id });
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [p(0.5, 0.5)] }, 'customer'), true);
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [p(1.5, 0.5)] }, 'customer'), false);
  // t: the event time on the sender's clock (ms), so the browser computes fling speed from real timing
  assert.equal(validateClient({ type: 'touch', phase: 'move', points: [p(0.5, 0.5)], t: 1234.5 }, 'customer'), true);
  assert.equal(validateClient({ type: 'touch', phase: 'move', points: [p(0.5, 0.5)], t: 'x' }, 'customer'), false);
  assert.equal(validateClient({ type: 'touch', phase: 'move', points: [p(0.5, 0.5)], t: -1 }, 'customer'), false);
  assert.equal(validateClient({ type: 'touch', phase: 'move', points: Array.from({ length: 6 }, (_, i) => p(0.1, 0.1, i)) }, 'customer'), false);
  assert.equal(validateClient({ type: 'touch', phase: 'pinch', points: [] }, 'customer'), false);
});
test('key whitelist and text cap', () => {
  assert.equal(validateClient({ type: 'key', key: 'Enter' }, 'agent'), true);
  assert.equal(validateClient({ type: 'key', key: 'F5' }, 'agent'), false);
  assert.equal(validateClient({ type: 'text', value: '보험', selStart: 2, selEnd: 2 }, 'customer'), true);
  assert.equal(validateClient({ type: 'text', value: 'x'.repeat(10001), selStart: 0, selEnd: 0 }, 'customer'), false);
});
test('share signaling shapes', () => {
  assert.equal(validateClient({ type: 'share-answer', jsep: { type: 'answer', sdp: 'v=0' } }, 'customer'), true);
  assert.equal(validateClient({ type: 'share-answer', jsep: { type: 'offer', sdp: 'v=0' } }, 'customer'), false);
  assert.equal(validateClient({ type: 'share-ice', candidate: null }, 'agent'), true);
  assert.equal(validateClient({ type: 'share-ice', candidate: { candidate: 'c' } }, 'agent'), true);
  assert.equal(validateClient({ type: 'p2p', data: { sdp: 'x' } }, 'agent'), true);
  assert.equal(validateClient({ type: 'p2p', data: 'x' }, 'agent'), false);
});
test('tab, nav, replies', () => {
  assert.equal(validateClient({ type: 'tab', action: 'new' }, 'customer'), true);
  assert.equal(validateClient({ type: 'tab', action: 'close', id: 't1' }, 'customer'), true);
  assert.equal(validateClient({ type: 'tab', action: 'kill' }, 'customer'), false);
  assert.equal(validateClient({ type: 'nav', action: 'go', url: 'naver.com' }, 'agent'), true);
  assert.equal(validateClient({ type: 'nav', action: 'go', url: 'x'.repeat(2049) }, 'agent'), false);
  assert.equal(validateClient({ type: 'dialog-reply', id: 'd1', accept: true }, 'agent'), true);
  assert.equal(validateClient({ type: 'dialog-reply', id: 'd1', accept: 'yes' }, 'agent'), false);
  assert.equal(validateClient({ type: 'pick-reply', id: 'p1', value: ['a', 'b'] }, 'agent'), true);
  assert.equal(validateClient({ type: 'pick-reply', id: 'p1', value: 3 }, 'agent'), false);
  assert.equal(validateClient({ type: 'wheel', x: 0.5, y: 0.5, dy: 120 }, 'agent'), true);
  assert.equal(validateClient({ type: 'wheel', x: 0.5, y: 0.5, dy: 99999 }, 'agent'), false);
});
test('file-reply size cap 7MiB', () => {
  const big = 'A'.repeat(Math.ceil(7 * 1024 * 1024 * 4 / 3) + 8);
  assert.equal(validateClient({ type: 'file-reply', id: 'f1', files: [{ name: 'a.png', data: big }] }, 'customer'), false);
  assert.equal(validateClient({ type: 'file-reply', id: 'f1', files: [{ name: 'a.png', data: 'aGVsbG8=' }] }, 'customer'), true);
  assert.equal(validateClient({ type: 'file-reply', id: 'f1', files: [] }, 'customer'), true);
});
test('unknown types and garbage rejected', () => {
  assert.equal(validateClient({ type: 'eval', code: '1' }, 'agent'), false);
  assert.equal(parseClientMessage('{bad json', 'agent'), null);
  assert.equal(parseClientMessage('null', 'agent'), null);
  assert.equal(parseClientMessage('[1]', 'agent'), null);
  assert.deepEqual(parseClientMessage('{"type":"share-stop"}', 'agent'), { type: 'share-stop' });
});
test('FORWARD_TYPES', () => {
  assert.deepEqual([...FORWARD_TYPES].sort(),
    ['dialog-reply', 'file-reply', 'key', 'mouse', 'nav', 'pick-reply', 'tab', 'text', 'touch', 'wheel']);
});

test('mouse: a PC pointer as a real mouse (selects text), normalized point, 1-3 clicks', () => {
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 0.2, y: 0.3, clicks: 2 }, 'agent'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'move', x: 0.5, y: 0.5 }, 'customer'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'up', x: 1, y: 0 }, 'agent'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'drag', x: 0.5, y: 0.5 }, 'agent'), false);
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 1.2, y: 0.5 }, 'agent'), false);
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 0.5, y: 0.5, clicks: 9 }, 'agent'), false);
});
