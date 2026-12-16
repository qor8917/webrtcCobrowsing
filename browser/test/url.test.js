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
test('other schemes open as typed; file: and javascript: stay searches', () => {
  for (const u of ['chrome://version', 'chrome://settings', 'about:blank', 'view-source:https://a.com', 'data:text/html,hi'])
    assert.equal(toUrl(u), u);
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'file:///etc/passwd', 'FILE:///proc/self/environ'])
    assert.ok(toUrl(bad).startsWith('https://www.google.com/search?q='), bad);
});
test('host:port is a host, not a scheme', () => {
  assert.equal(toUrl('localhost:3000'), 'https://localhost:3000');
  assert.equal(toUrl('a.com:8080/x'), 'https://a.com:8080/x');
});
