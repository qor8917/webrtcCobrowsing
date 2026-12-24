import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTarget, TARGETS } from '../targets.js';

test('SHARE_TARGET defaults to android and accepts chrome', () => {
  assert.equal(resolveTarget(undefined), 'android');
  assert.equal(resolveTarget('android'), 'android');
  assert.equal(resolveTarget('chrome'), 'chrome');
  assert.equal(resolveTarget('chrome-gpu'), 'chrome-gpu');
});
test('the error for a mistyped SHARE_TARGET lists every target', () => {
  assert.throws(() => resolveTarget('x'), /android, chrome, chrome-gpu/);
});
test('a mistyped SHARE_TARGET stops the server instead of picking one', () => {
  for (const v of ['Android', '', 'toString', 'firefox']) assert.throws(() => resolveTarget(v), /SHARE_TARGET/);
});
test('chrome keeps its old limits', () => {
  const c = TARGETS.chrome;
  assert.deepEqual([c.poolSize, c.maxShares, c.startTimeoutMs, c.shareTimeoutMs, c.maxAgeMs], [2, 3, 60000, 15000, 1800000]);
});
