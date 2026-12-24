import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneIdentity } from '../phone.js';

test('without a customer the browser is an ordinary Android phone of its own Chrome version', () => {
  const p = phoneIdentity('Chrome/143.0.7499.40');
  assert.equal(p.ua, 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36');
  assert.deepEqual([p.tz, p.langs[0], p.uaData.mobile, p.uaData.brands[0].version], ['Asia/Seoul', 'ko-KR', true, '143']);
});
