import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toUrl } from '../url.js';

test('toUrl', () => {
  assert.equal(toUrl('naver.com'), 'https://naver.com');
  assert.equal(toUrl('  naver.com/news '), 'https://naver.com/news');
  assert.equal(toUrl('https://a.com/x?y=1'), 'https://a.com/x?y=1');
  assert.equal(toUrl('http://a.com'), 'http://a.com');
  assert.equal(toUrl('카카오 뱅크'), 'https://www.google.com/search?q=%EC%B9%B4%EC%B9%B4%EC%98%A4%20%EB%B1%85%ED%81%AC');
  assert.equal(toUrl('weather'), 'https://www.google.com/search?q=weather');
});
test('dangerous schemes become searches', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,hi', 'view-source:a.com', 'about:blank'])
    assert.ok(toUrl(bad).startsWith('https://www.google.com/search?q='), bad);
});
