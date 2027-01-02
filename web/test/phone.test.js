import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callKind, chromeLink, createRinger, createTones, days, notified, ringerFor, timeOf } from '../phone.js';

test('아이폰의 카카오톡과 인스타그램에서도 크롬으로 연다', () => {
  const ios = app => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${app}`, page = 'https://pc.ts.net:8443/phone.html?code=ab';
  for (const app of ['Version/26.0 Mobile/15E148 Safari/604.1 KAKAOTALK/26.11.2 (INAPP)', 'Mobile/23G83 Instagram 460.0.0.34.63 (iPhone15,2; iOS 26_6_1)']) assert.equal(chromeLink(ios(app), page), 'googlechromes://pc.ts.net:8443/phone.html?code=ab');
  for (const own of ['CriOS/159.0.8154.57 Mobile/15E148 Safari/604.1', 'Version/26.0 Mobile/15E148 Safari/604.1']) assert.equal(chromeLink(ios(own), page), null);
});

test('in-app browsers are sent to Chrome, with the whole link; Chrome itself stays', () => {
  const page = 'https://pc.ts.net:8443/phone.html?code=ab';
  for (const app of ['NAVER(inapp; search; 2100; 12.25.2)', 'KAKAOTALK 11.0']) {
    assert.equal(chromeLink(`Mozilla/5.0 (Linux; Android 17; SM-S921N) ${app}`, page), 'intent://pc.ts.net:8443/phone.html?code=ab#Intent;scheme=https;package=com.android.chrome;end');
  }
  assert.equal(chromeLink('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/159.0.0.0 Mobile Safari/537.36', page), null);
});

test('a call in the list: which icon, and what it says to who cannot see it', () => {
  const of = (result, mine) => { const { icon, label } = callKind({ result, mine }); return [icon, label]; };
  assert.deepEqual(of('accepted', false), ['in', '수신']);
  assert.deepEqual(of('missed', false), ['missed', '부재중']);
  assert.deepEqual(of('declined', false), ['declined', '거부']);
  assert.deepEqual(of('accepted', true), ['out', '발신']);
  assert.deepEqual(of('missed', true), ['out', '발신, 응답 없음']);
  assert.deepEqual(of('declined', true), ['out', '발신, 상대가 거절']);
});

test('the date has a row of its own, a call only its time', () => {
  const now = new Date(2026, 11, 27, 16, 0), at = (...d) => ({ at: new Date(...d).getTime() });
  const calls = [at(2025, 11, 31, 9, 5), at(2026, 11, 24, 23, 59), at(2026, 11, 26, 0, 1), at(2026, 11, 26, 13, 0), at(2026, 11, 27, 9, 5)];
  assert.deepEqual(days(calls, now).map(([day, l]) => [day, l.length]), [['2025년 12월 31일 수요일', 1], ['12월 24일 목요일', 1], ['어제', 2], ['오늘', 1]]);
  assert.match(timeOf(new Date(2026, 11, 24, 9, 5)), /^\S+ 9:05$/);
  assert.deepEqual(days([]), []);
});

test('names are grouped by their first consonant, as in a phone\'s contacts; others by letter, the rest last', async () => {
  const { groups } = await import('../phone.js');
  const got = groups(['최하나', '김둘', 'Bob', '까치', '강셋', '7번', 'amy'].map(name => ({ name })));
  assert.deepEqual(got.map(([k, l]) => [k, l.map(p => p.name)]), [['ㄱ', ['강셋', '김둘', '까치']], ['ㅊ', ['최하나']], ['A', ['amy']], ['B', ['Bob']], ['#', ['7번']]]);
});

test('answering: a tap, or pushing the button far enough; pushed a little it springs back', async () => {
  const { slidable } = await import('../phone.js');
  const on = {}, button = { style: {}, classList: { toggle() {}, remove() {} }, setPointerCapture() {}, addEventListener: (n, f) => { on[n] = f; } };
  let done = 0;
  slidable(button, () => { done++; });
  const push = (x, y, end = 'pointerup') => { on.pointerdown({ clientX: 0, clientY: 0 }); on.pointermove({ clientX: x, clientY: y }); on[end]({ clientX: x, clientY: y }); if (end === 'pointerup') on.click({ detail: 1 }); };
  push(2, 1); assert.equal(done, 1, 'a tap');
  push(0, -120); assert.equal(done, 2, 'pushed, and its click does not count again');
  push(40, 0); assert.equal(done, 2, 'too short');
  assert.equal(button.style.translate, '');
  push(0, -120, 'pointercancel'); assert.equal(done, 2);
  on.click({ detail: 0 }); assert.equal(done, 3, 'the keyboard');
});

test('the history reads downwards: the latest call is the last one, and a short list keeps the latest', async () => {
  const { history } = await import('../phone.js');
  const calls = [5, 4, 3, 2, 1].map(at => ({ at })); // as the server sends them, latest first
  assert.deepEqual(history(calls).map(c => c.at), [1, 2, 3, 4, 5]);
  assert.deepEqual(history(calls, 3).map(c => c.at), [3, 4, 5]);
  assert.equal(calls[0].at, 5, 'the list itself is left alone');
});

test('our own app: knows itself, and is not sent to Chrome', async () => {
  const { inApp } = await import('../phone.js');
  const app = 'Mozilla/5.0 (Linux; Android 16; SM-S921N; wv) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36 CobrowseApp/1';
  assert.equal(inApp(app), true);
  assert.equal(chromeLink(app, 'https://a.b/phone.html'), null);
  assert.equal(inApp(app.replace(' CobrowseApp/1', '')), false);
});

// ---- the settings page: what this phone allows
const { settingRows } = await import('../phone.js');
const states = rows => Object.fromEntries(rows.map(r => [r.id, r.state]));
test('settings in our app: each of the phone\'s permissions, with what is lost without it', () => {
  const rows = settingRows({ app: true, alarm: true, full: false, seen: { camera: true, microphone: true, overlay: false, location: false } });
  assert.deepEqual(states(rows), { alarm: 'on', full: 'off', camera: 'on', microphone: 'on', overlay: 'off', location: 'off' });
  assert.match(rows.find(r => r.id === 'overlay').note, /상대에게도/);
  assert.ok(rows.every(r => r.name && r.note && r.label));
});
test('the dot on the settings button: something is turned off; what will still be asked is not', async () => {
  const { anyOff } = await import('../phone.js');
  const with_ = (alarm, seen) => anyOff(settingRows({ app: false, alarm, seen }));
  assert.equal(with_(true, { camera: 'granted', microphone: 'prompt' }), false);
  assert.equal(with_(true, { camera: 'denied' }), true);
  assert.equal(with_(false, {}), true);
});
test('settings in a browser: nothing that only the app has; what will be asked when needed is not called off', () => {
  const rows = settingRows({ app: false, alarm: false, seen: { camera: 'granted', microphone: 'prompt', location: 'denied' } });
  assert.deepEqual(states(rows), { alarm: 'off', camera: 'on', microphone: 'ask', location: 'off' });
});
test('settings: what cannot be known is left out (an older app, a browser that does not tell)', () => {
  assert.deepEqual(states(settingRows({ app: true, alarm: true, full: true, seen: {} })), { alarm: 'on', full: 'on' });
});

test("settings in our iPhone app: no switch that an iPhone does not have", () => {
  const seen = { camera: true, microphone: false, overlay: false, location: true };
  assert.deepEqual(states(settingRows({ app: true, iPhone: true, alarm: false, full: true, seen })), { camera: 'on', microphone: 'off', location: 'on' });
  assert.deepEqual(states(settingRows({ app: true, iPhone: true, alarm: true, full: true, seen })), { alarm: 'on', full: 'on', camera: 'on', microphone: 'off', location: 'on' });
});

test('in our app the phone rings with its own ringtone, for as long as it is told to', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const told = [], r = createRinger(class { constructor() { assert.fail('no sound of the page: that goes by the media volume'); } }, on => told.push(on));
  r.unlock();
  assert.equal(r.start(), true); assert.equal(r.start(), true); r.stop();
  assert.deepEqual(told, [true, true, false]);
});

test('the ringing over the lock screen opens no sound output when it is tapped: the call would go by the media volume', () => {
  const Audio = class { constructor() { assert.fail('a sound output before the microphone'); } };
  const told = [], post = m => told.push(m);
  ringerFor({ ua: 'Linux; Android 17; Chrome/159.0.0.0 CobrowseApp/1', alone: true, post, Audio }).unlock();
  const inFront = ringerFor({ ua: 'Linux; Android 17; Chrome/159.0.0.0 CobrowseApp/6', post, Audio });
  inFront.unlock(); inFront.start(); inFront.stop();
  assert.deepEqual(told, [{ type: 'bell', on: true }, { type: 'bell', on: false }]);
});

test('a browser rings by ordinary notifications only: no sound of the page, no shaking', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { vibrate: () => assert.fail('it shakes') } });
  t.after(() => (before ? Object.defineProperty(globalThis, 'navigator', before) : delete globalThis.navigator));
  const Audio = class { constructor() { assert.fail('a sound of the page'); } };
  for (const ua of ['Linux; Android 10; K) Chrome/159.0.0.0', 'Macintosh; Intel Mac OS X 10_15_7) Chrome/159.0.0.0', 'Windows NT 10.0) Chrome/159.0.0.0', 'iPhone; CPU iPhone OS 18_7) Mobile/15E148']) {
    const r = ringerFor({ ua, push: true, post: () => assert.fail('there is no app'), Audio });
    r.unlock(); assert.equal(r.start(), false); r.stop();
  }
});

test('where a browser has no notifications the page still rings, but never on Android: that goes by the media volume', () => {
  assert.equal(notified('iPhone; CPU iPhone OS 18_7) Mobile/15E148', false), false);
  assert.equal(notified('Linux; Android 10; K) Chrome/159.0.0.0', false), true);
  assert.equal(notified('Linux; Android 17) CobrowseApp/5', true), false); // the app rings
});

// ---- the sounds of dialling and of the end
function tones(t, ua) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const told = [], beeps = [];
  const node = { connect: x => x, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, frequency: {}, start() {}, stop() {} };
  class Audio { currentTime = 0; destination = {}; resume() {} close() { beeps.push('closed'); } createGain() { return node; } createOscillator() { return { ...node, frequency: { set value(f) { beeps.push(f); } } }; } }
  return { told, beeps, tones: createTones({ ua, post: m => told.push(m), Audio }), pass: ms => t.mock.timers.tick(ms) };
}
const PHONE = 'Linux; Android 17; Chrome/159.0.0.0 Mobile Safari/537.36';

test('our app makes the sounds itself, by the call volume: told again while it dials, and nothing of the page is heard', t => {
  const s = tones(t, `${PHONE} CobrowseApp/6`);
  s.tones.dial(); s.tones.dial(); s.tones.off(); s.tones.end();
  assert.deepEqual(s.told.map(m => [m.type, m.kind]), ['dial', 'dial', 'off', 'end'].map(kind => ['tone', kind]));
  const [dial, , off, end] = s.told;
  assert.ok(dial.every > 1000 && !end.every && !off.notes);
  for (const { notes } of [dial, end]) assert.ok(notes.length && notes.every(([hz, at]) => hz > 200 && hz < 2000 && at >= 0 && at < 3000));
  assert.deepEqual(s.beeps, []);
});

test('Android without the new app: silent, or the voice after it would go by the media volume', t => {
  for (const ua of [PHONE, `${PHONE} CobrowseApp/5`]) {
    const s = tones(t, ua);
    s.tones.dial(); s.tones.end(); s.pass(9000);
    assert.deepEqual([s.told, s.beeps], [[], []]);
    t.mock.timers.reset();
  }
});

test('a computer: the same tune again and again until it is off, and another one at the end', t => {
  const s = tones(t, 'Windows NT 10.0');
  s.tones.dial(); s.tones.dial(); const once = [...s.beeps]; assert.ok(once.length);
  s.pass(3000); assert.deepEqual(s.beeps, [...once, ...once]);
  s.tones.off(); s.beeps.length = 0; s.pass(9000); assert.deepEqual(s.beeps, []);
  s.tones.end(); assert.ok(s.beeps.length); assert.notDeepEqual(s.beeps, once);
});

test('under a name: an iPhone or a Mac, and when it rings', async () => {
  const { about } = await import('../phone.js');
  assert.equal(about({ ready: true }), '');
  assert.equal(about({ ready: true, on: ['iPhone'] }), '아이폰');
  assert.equal(about({ ready: false, on: ['Mac', 'iPhone'] }), '맥과 아이폰, 상담 전화를 열어 두면 울려요');
  assert.equal(about({ ready: false }), '상담 전화를 열어 두면 울려요');
});
