import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeLink, resultText, when } from '../phone.js';

test('in-app browsers are sent to Chrome, with the whole link; Chrome itself stays', () => {
  const page = 'https://pc.ts.net:8443/phone.html?code=ab';
  for (const app of ['NAVER(inapp; search; 2100; 12.25.2)', 'KAKAOTALK 11.0']) {
    assert.equal(chromeLink(`Mozilla/5.0 (Linux; Android 17; SM-S921N) ${app}`, page), 'intent://pc.ts.net:8443/phone.html?code=ab#Intent;scheme=https;package=com.android.chrome;end');
  }
  assert.equal(chromeLink('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/159.0.0.0 Mobile Safari/537.36', page), null);
});

test('a call in the list says what it was, from this side', () => {
  assert.equal(resultText({ result: 'missed', mine: false }), '부재중');
  assert.equal(resultText({ result: 'missed', mine: true }), '응답 없음');
  assert.match(when(new Date(2026, 11, 24, 9, 5), new Date(2026, 11, 26)), /^12월 24일 .*9:05$/);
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
