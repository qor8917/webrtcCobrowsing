import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '../static.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'www');
let server, base;
before(async () => {
  server = http.createServer(serveStatic(root));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function get(p) {
  return new Promise((resolve, reject) => {
    // raw path: http.get would normalize nothing, so traversal reaches the handler as-is
    http.get(base + p, res => { res.resume(); resolve({ status: res.statusCode, headers: res.headers }); }).on('error', reject);
  });
}

test('serves index.html for /', async () => {
  const r = await get('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/html/);
});
test('blocks path traversal', async () => {
  assert.equal((await get('/../static.test.js')).status, 404);
  assert.equal((await get('/%2e%2e/static.test.js')).status, 404);
  assert.equal((await get('/..%2fstatic.test.js')).status, 404);
});
test('404 for missing file', async () => {
  assert.equal((await get('/nope.js')).status, 404);
});
