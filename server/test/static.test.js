import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveApp, serveStatic } from '../static.js';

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

test('the app to install: one address, only once there is a file, and never anything else', async t => {
  const app = serveApp(path.join(root, 'index.html')), none = serveApp(path.join(root, 'none'));
  const s = http.createServer((q, r) => { if (!(q.url.startsWith('/none') ? none : app)(Object.assign(q, { url: q.url.replace('/none', '') }), r)) { r.writeHead(418); r.end(); } });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close());
  const at = `http://127.0.0.1:${s.address().port}`;
  const got = await fetch(at + '/cobrowse.apk'), body = await got.arrayBuffer();
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match(got.headers.get('content-disposition'), /cobrowse\.apk/);
  assert.equal(Number(got.headers.get('content-length')), body.byteLength);
  assert.equal((await (await fetch(at + '/cobrowse.apk', { method: 'HEAD' })).arrayBuffer()).byteLength, 0);
  assert.equal((await fetch(at + '/none/cobrowse.apk')).status, 404);
  assert.equal((await fetch(at + '/index.html')).status, 418);
  assert.equal((await fetch(at + '/cobrowse.apk', { method: 'POST' })).status, 418);
});

test('the app: ten an hour for one address, four at once for all, and a slot comes back when one is through', async t => {
  let now = 1e12, ip = '1.1.1.1';
  const app = serveApp(path.join(root, 'index.html'), { ipOf: () => ip, now: () => now });
  const held = [], s = http.createServer((q, r) => { if (q.headers.hold) { const end = r.end; r.end = () => {}; held.push(() => end.call(r)); } app(q, r); });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close());
  const url = `http://127.0.0.1:${s.address().port}/cobrowse.apk`, get = async o => { const r = await fetch(url, o); await r.text(); return r; };
  for (let i = 0; i < 10; i++) assert.equal((await get()).status, 200);
  const no = await get(); assert.equal(no.status, 429); assert.equal(no.headers.get('retry-after'), '3600');
  assert.equal((await get({ method: 'HEAD' })).status, 200, 'looking costs nothing');
  ip = '2.2.2.2'; assert.equal((await get()).status, 200, 'nobody else');
  ip = '1.1.1.1'; now += 3600e3; assert.equal((await get()).status, 200);
  ip = '2001:db8:1:2::1'; for (let i = 0; i < 10; i++) await get(); ip = '2001:db8:1:2:9::7'; assert.equal((await get()).status, 429, 'one home of IPv6');
  const open = []; for (let i = 0; i < 4; i++) { ip = `3.3.3.${i}`; open.push(await new Promise((f, r) => http.get(url, { agent: false, headers: { hold: '1' } }, f).on('error', r))); }
  ip = '4.4.4.4'; assert.equal((await get()).status, 503);
  held.splice(0).forEach(f => f()); open.forEach(r => r.resume()); await new Promise(r => setTimeout(r, 50));
  assert.equal((await get()).status, 200, 'and being turned away did not count');
});
