import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateClient, parseClientMessage, INPUT_TYPES } from '../protocol.js';

test('join requires valid room and role', () => {
  assert.equal(validateClient({ type: 'join', room: 'abc-123', role: 'agent' }, null), true);
  assert.equal(validateClient({ type: 'join', room: 'r', role: 'agent', resume: true }, null), true);
  assert.equal(validateClient({ type: 'join', room: 'r', role: 'agent', resume: 'y' }, null), false);
  assert.equal(validateClient({ type: 'join', room: 'a b', role: 'agent' }, null), false);
  assert.equal(validateClient({ type: 'join', room: 'abc', role: 'admin' }, null), false);
  assert.equal(validateClient({ type: 'touch', phase: 'start', points: [] }, null), false);
});
test('role-restricted messages', () => {
  for (const type of ['share-start', 'share-stop']) { // either side starts and ends it, once in a room
    for (const role of ['agent', 'customer']) assert.equal(validateClient({ type }, role), true);
    assert.equal(validateClient({ type }, null), false);
  }
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'agent'), false);
});
test('device ranges', () => {
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' }, 'customer'), true);
  assert.equal(validateClient({ type: 'device', w: NaN, h: 756, dpr: 3, ua: 'x' }, 'customer'), false);
  assert.equal(validateClient({ type: 'device', w: 390, h: 756, dpr: 0, ua: 'x' }, 'customer'), false);
});
test('device identity: platform, languages, time zone, client hints', () => {
  const d = { type: 'device', w: 390, h: 756, dpr: 3, ua: 'x' };
  const uaData = { brands: [{ brand: 'Chromium', version: '131' }], fullVersionList: [{ brand: 'Chromium', version: '131.0.1' }], mobile: true, wow64: false,
    platform: 'Android', platformVersion: '14.0.0', architecture: '', model: 'Pixel 8', bitness: '' };
  assert.equal(validateClient({ ...d, platform: 'iPhone', langs: ['ko-KR', 'en'], tz: 'Asia/Seoul', uaData }, 'customer'), true);
  assert.equal(validateClient({ ...d, tz: 'Etc/GMT+9' }, 'customer'), true);
  assert.equal(validateClient({ ...d, tz: 'Asia/Seoul; x' }, 'customer'), false);
  assert.equal(validateClient({ ...d, langs: ['ko KR'] }, 'customer'), false);
  assert.equal(validateClient({ ...d, langs: 'ko' }, 'customer'), false);
  assert.equal(validateClient({ ...d, uaData: { ...uaData, mobile: 'yes' } }, 'customer'), false);
  assert.equal(validateClient({ ...d, uaData: { ...uaData, brands: [{ brand: 1 }] } }, 'customer'), false);
});
test('geo-reply: customer only, a real position or a refusal', () => {
  assert.equal(validateClient({ type: 'geo-reply', id: 'g1', ok: true, lat: 37.5, lng: 127, acc: 20 }, 'customer'), true);
  assert.equal(validateClient({ type: 'geo-reply', id: 'g1', ok: false }, 'customer'), true);
  assert.equal(validateClient({ type: 'geo-reply', id: 'g1', ok: true, lat: 37.5, lng: 127, acc: 20 }, 'agent'), false);
  assert.equal(validateClient({ type: 'geo-reply', id: 'g1', ok: true, lat: 91, lng: 127, acc: 20 }, 'customer'), false);
  assert.equal(validateClient({ type: 'geo-reply', id: 'g1', ok: true }, 'customer'), false);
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
test('key shapes and text cap', () => {
  assert.equal(validateClient({ type: 'key', key: 'Enter' }, 'agent'), true);
  assert.equal(validateClient({ type: 'key', key: 'a', code: 'KeyA', mods: 2, phase: 'down' }, 'agent'), true);
  assert.equal(validateClient({ type: 'key', key: 'Control', code: 'ControlLeft', mods: 2, phase: 'up' }, 'customer'), true);
  assert.equal(validateClient({ type: 'key', key: '' }, 'agent'), false);
  assert.equal(validateClient({ type: 'key', key: 'x'.repeat(33) }, 'agent'), false);
  assert.equal(validateClient({ type: 'key', key: 'a', mods: 16 }, 'agent'), false);
  assert.equal(validateClient({ type: 'key', key: 'a', phase: 'press' }, 'agent'), false);
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 0.5, y: 0.5, mods: 2 }, 'agent'), true);
  assert.equal(validateClient({ type: 'wheel', x: 0.5, y: 0.5, dy: 100, mods: 1.5 }, 'agent'), false);
  assert.equal(validateClient({ type: 'text', value: '보험', selStart: 2, selEnd: 2 }, 'customer'), true);
  assert.equal(validateClient({ type: 'text', value: 'x'.repeat(10001), selStart: 0, selEnd: 0 }, 'customer'), false);
});
test('share signaling shapes', () => {
  assert.equal(validateClient({ type: 'share-answer', jsep: { type: 'answer', sdp: 'v=0' } }, 'customer'), true);
  assert.equal(validateClient({ type: 'share-answer', jsep: { type: 'offer', sdp: 'v=0' } }, 'customer'), false);
  assert.equal(validateClient({ type: 'share-ice', candidate: null }, 'agent'), true);
  assert.equal(validateClient({ type: 'share-ice', candidate: { candidate: 'c' } }, 'agent'), true);
  assert.equal(validateClient({ type: 'p2p', data: { sdp: 'x' } }, 'agent'), false); // the call goes through Janus now
  assert.equal(validateClient({ type: 'call-publish', jsep: { type: 'offer', sdp: 'x' } }, 'customer'), true);
  assert.equal(validateClient({ type: 'call-publish', jsep: { type: 'answer', sdp: 'x' } }, 'customer'), false);
  assert.equal(validateClient({ type: 'call-answer', jsep: { type: 'answer', sdp: 'x' } }, 'agent'), true);
  assert.equal(validateClient({ type: 'call-answer', jsep: { type: 'offer', sdp: 'x' } }, 'agent'), false);
  assert.equal(validateClient({ type: 'call-again' }, 'customer'), true);
  assert.equal(validateClient({ type: 'share-again' }, 'customer'), true);
  assert.equal(validateClient({ type: 'call-ice', target: 'pub', candidate: null }, 'agent'), true);
  assert.equal(validateClient({ type: 'call-ice', target: 'sub', candidate: { candidate: 'c' } }, 'agent'), true);
  assert.equal(validateClient({ type: 'call-ice', target: 'other', candidate: null }, 'agent'), false);
});
test('wheel', () => {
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
  for (const role of ['agent', 'customer']) assert.deepEqual(parseClientMessage('{"type":"leave"}', role), { type: 'leave' });
});
test('INPUT_TYPES: what may come over the data channel', () => {
  assert.deepEqual([...INPUT_TYPES].sort(),
    ['key', 'mark', 'mouse', 'private', 'text', 'touch', 'wheel']);
});

test('mouse: a PC pointer as a real mouse (selects text), normalized point, 1-3 clicks', () => {
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 0.2, y: 0.3, clicks: 2 }, 'agent'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'move', x: 0.5, y: 0.5 }, 'customer'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'up', x: 1, y: 0 }, 'agent'), true);
  assert.equal(validateClient({ type: 'mouse', phase: 'drag', x: 0.5, y: 0.5 }, 'agent'), false);
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 1.2, y: 0.5 }, 'agent'), false);
  assert.equal(validateClient({ type: 'mouse', phase: 'down', x: 0.5, y: 0.5, clicks: 9 }, 'agent'), false);
});

test('net: how a line does, in percent and milliseconds, or that nobody measures', () => {
  for (const role of ['agent', 'customer']) {
    for (const m of [{ loss: 0 }, { loss: 100, delay: 0 }, { loss: 3.5, delay: 420 }, { off: true }]) assert.equal(validateClient({ type: 'net', ...m }, role), true, JSON.stringify(m));
    for (const m of [{}, { loss: -1 }, { loss: 101 }, { loss: '5' }, { loss: NaN }, { loss: 1, delay: -1 }, { loss: 1, delay: 1e9 }, { off: 1 }]) assert.equal(validateClient({ type: 'net', ...m }, role), false, JSON.stringify(m));
  }
  assert.equal(validateClient({ type: 'net', loss: 0 }, null), false);
});

test('mark: either side draws on the shared screen, a few points at a time', () => {
  const m = { type: 'mark', id: 3, phase: 'move', points: [[0, 1], [.5, .25]] };
  assert.equal(validateClient(m, 'agent'), true);
  assert.equal(validateClient({ ...m, phase: 'end', points: [] }, 'agent'), true);
  assert.equal(validateClient(m, 'customer'), true);
  for (const bad of [{ id: -1 }, { id: 1.5 }, { phase: 'x' }, { points: [[0, 2]] }, { points: [[0]] }, { points: [[0, 0, 0]] }, { points: ['a'] }, { points: null }, { points: Array(51).fill([0, 0]) }])
    assert.equal(validateClient({ ...m, ...bad }, 'agent'), false, JSON.stringify(bad));
});

test('private: only the customer closes or opens the field they are typing in', () => {
  assert.equal(validateClient({ type: 'private', on: true }, 'customer'), true);
  assert.equal(validateClient({ type: 'private', on: false }, 'customer'), true);
  assert.equal(validateClient({ type: 'private', on: false }, 'agent'), false);
  assert.equal(validateClient({ type: 'private', on: 1 }, 'customer'), false);
});

test('media: how their camera and the two pictures do, nothing else', () => {
  const m = { type: 'media', hidden: false, camera: 'muted', sending: false, receiving: true, playing: true, self: true };
  assert.equal(validateClient(m, 'customer'), true);
  assert.equal(validateClient(m, 'agent'), true);
  assert.equal(validateClient({ ...m, camera: 'x\ny' }, 'agent'), false);
  assert.equal(validateClient({ ...m, hidden: 'no' }, 'agent'), false);
});

test('an offer may carry its number', () => {
  const jsep = { type: 'offer', sdp: 'x' };
  for (const type of ['call-publish', 'input-publish']) {
    assert.equal(validateClient({ type, jsep, n: 3 }, 'agent'), true);
    assert.equal(validateClient({ type, jsep }, 'agent'), true);
    assert.equal(validateClient({ type, jsep, n: 'x' }, 'agent'), false);
  }
});

test('screen: either side says that their picture is now their screen; the app sends the screen by itself', () => {
  for (const role of ['agent', 'customer']) {
    assert.deepEqual(parseClientMessage('{"type":"screen","on":true}', role), { type: 'screen', on: true });
    const offer = { type: 'screen-publish', n: 1, jsep: { type: 'offer', sdp: 'x' } };
    assert.deepEqual(parseClientMessage(JSON.stringify(offer), role), offer);
    assert.ok(parseClientMessage('{"type":"call-ice","target":"screen","candidate":null}', role));
  }
  assert.equal(parseClientMessage('{"type":"screen"}', 'agent'), null);
  assert.equal(parseClientMessage('{"type":"screen-publish","jsep":{"type":"answer","sdp":"x"}}', 'agent'), null);
  assert.equal(parseClientMessage('{"type":"screen","on":true}', null), null);
});

test('what a side may use, and a screen being asked for', () => {
  const m = { type: 'my-media', asking: false, audio: true, video: false };
  for (const role of ['agent', 'customer']) { assert.ok(validateClient(m, role)); assert.ok(validateClient({ type: 'screen-asking', on: true }, role)); }
  assert.equal(validateClient({ ...m, video: 'yes' }, 'agent'), false);
  assert.equal(validateClient({ type: 'screen-asking' }, 'agent'), false);
});

test('sound: by which volume the other side is heard, for the log', () => {
  const m = { type: 'sound', mode: 'call', uses: ['voice', 'media'], aec: true };
  assert.equal(validateClient(m, 'customer'), true);
  assert.equal(validateClient({ ...m, uses: [] }, 'agent'), true);
  for (const bad of [{ mode: 'x\ny' }, { uses: ['x'] }, { uses: 'voice' }, { uses: Array(9).fill('voice') }, { aec: 1 }, { waited: -1 }, { waited: 1e9 }, { waited: 'x' }, { repair: 'x' }]) assert.equal(validateClient({ ...m, ...bad }, 'agent'), false);
  for (const more of [{ waited: 2100 }, { repair: 'begins' }, { waited: 2100, repair: 'done' }]) assert.equal(validateClient({ ...m, ...more }, 'agent'), true);
});

test('what was done about a picture that stood still, for the log', () => {
  const m = { type: 'mend', how: 'camera', source: false };
  for (const role of ['agent', 'customer']) assert.ok(validateClient(m, role));
  for (const bad of [{ how: 'magic' }, { source: 'yes' }]) assert.ok(!validateClient({ ...m, ...bad }, 'agent'));
});

test('why a phone could not show its screen, for the log', () => {
  assert.ok(validateClient({ type: 'screen-trouble', detail: 'SecurityException' }, 'customer'));
  for (const detail of [undefined, 5, 'x'.repeat(301)]) assert.ok(!validateClient({ type: 'screen-trouble', detail }, 'customer'));
  assert.ok(validateClient({ type: 'screen-sends', detail: 'H264 1280x576' }, 'customer'));
  assert.ok(!validateClient({ type: 'screen-sends', detail: 5 }, 'customer'));
});
test('photos in a call: a question of 1 to 200 letters, a chip, a photo by its number', () => {
  for (const role of ['agent', 'customer']) {
    const ok = m => validateClient(m, role);
    for (const [text, want] of [['나비 하품', true], ['가'.repeat(200), true], ['가'.repeat(201), false], ['', false], [' \n', false], [undefined, false], [['가'], false]]) assert.equal(ok({ type: 'photo-ask', text }), want);
    for (const [key, want] of [['cats:나비', true], ['when', true], ['', false], ['x'.repeat(61), false], [1, false]]) assert.equal(ok({ type: 'photo-drop', key }), want);
    for (const [id, want] of [[1, true], [null, true], [0, false], [1.5, false], ['1', false], [undefined, false]]) assert.equal(ok({ type: 'photo-open', id }), want);
    for (const type of ['photo-more', 'photo-close']) assert.equal(ok({ type }), true);
  }
  for (const type of ['photo-more', 'photo-close']) assert.equal(validateClient({ type }, null), false);
  assert.equal(INPUT_TYPES.has('photo-ask'), false);
});
