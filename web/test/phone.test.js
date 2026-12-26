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
