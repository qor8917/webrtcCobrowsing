import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAuth, safeNext } from '../auth.js';

const PW = 'right horse', make = (opts = {}) => createAuth({ password: PW, secret: 's1', ...opts });
const pair = setCookie => setCookie.split(';')[0];

test('the cookie from a login is accepted, along with other cookies', () => {
  const auth = make();
  assert.equal(auth.login(PW), 'ok');
  assert.equal(auth.isAgent(`a=b; ${pair(auth.cookie())}; c=d`), true);
});

test('no cookie, a made up one, a changed expiry, another secret or an old password: not an agent', () => {
  const auth = make(), good = pair(auth.cookie());
  const [name, value] = good.split('='), [exp, sig] = value.split('.');
  for (const c of [undefined, '', `${name}=`, `${name}=x`, `${name}=${exp}`, `${name}=${Number(exp) + 1}.${sig}`, `${name}=${exp}.${sig}x`, `${name}=NaN.${sig}`]) {
    assert.equal(auth.isAgent(c), false, String(c));
  }
  assert.equal(make({ secret: 's2' }).isAgent(good), false);
  assert.equal(make({ password: 'changed' }).isAgent(good), false);
});

test('the cookie runs out after 12 hours and is out of reach of scripts and other sites', () => {
  let now = 1e12;
  const auth = make({ now: () => now }), set = auth.cookie();
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(set.includes(flag), flag);
  now += 12 * 3600e3 - 1000;
  assert.equal(auth.isAgent(pair(set)), true);
  now += 2000;
  assert.equal(auth.isAgent(pair(set)), false);
});

test('wrong passwords close the login for that address, not for others and not for those already in', () => {
  let now = 1e12;
  const auth = make({ now: () => now }), inside = pair(auth.cookie());
  for (let i = 0; i < 5; i++) assert.equal(auth.login('guess' + i, '1.1.1.1'), 'wrong');
  assert.equal(auth.login(PW, '1.1.1.1'), 'locked');
  assert.equal(auth.login(PW, '2.2.2.2'), 'ok');
  assert.equal(auth.isAgent(inside), true);
  now += 3600e3;
  assert.equal(auth.login(PW, '1.1.1.1'), 'ok');
});

test('a missing password or secret is no open door', () => {
  assert.throws(() => createAuth({ password: '', secret: 's' }));
  assert.throws(() => createAuth({ password: 'p', secret: undefined }));
});

test('after the login only our own agent pages can be next', () => {
  for (const ok of ['/', '/index.html', '/agent.html?room=ab-12', '/agent.html?room=ab-12&phone=1', '/phone.html?as=agent']) assert.equal(safeNext(ok), ok);
  for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/agent.html?room=<x>', '/agent.html\r\nX: y', null, undefined, '/other']) assert.equal(safeNext(bad), '/', String(bad));
});

test('safeNext: /photos.html을 허용하고 //evil.example/photos.html은 막는다', () => {
  assert.equal(safeNext('/photos.html'), '/photos.html');
  for (const bad of ['//evil.example/photos.html', 'https://evil.example/photos.html', '/photos.html?x=1', '/x/photos.html']) assert.equal(safeNext(bad), '/', bad);
});

test('over HTTP: agent pages need the login, everything else does not', async t => {
  let now = Date.now();
  const auth = make({ now: () => now });
  const server = http.createServer((req, res) => { auth.gate(req, res).then(done => { if (!done) res.end('page'); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const go = (path, opts) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { redirect: 'manual', ...opts });
  const post = (password, next = '/agent.html?room=r1') => go('/login', { method: 'POST', body: new URLSearchParams({ password, next }) });

  for (const p of ['/', '/index.html', '/agent.html?room=r1', '/%61gent.html']) {
    const r = await go(p);
    assert.equal(r.status, 303, p);
    assert.match(r.headers.get('location'), /^\/login\.html\?next=/);
  }
  assert.equal((await go('/agent.html?room=r1')).headers.get('location'), '/login.html?next=' + encodeURIComponent('/agent.html?room=r1'));
  for (const p of ['/customer.html?room=r1', '/login.html', '/style.css', '/call.js']) assert.equal(await (await go(p)).text(), 'page', p);

  const wrong = await post('nope');
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.match(wrong.headers.get('location'), /^\/login\.html\?.*error=wrong/);
  for (let i = 0; i < 4; i++) await post('nope');
  assert.match((await post(PW)).headers.get('location'), /error=locked&wait=60/);
  now += 3600e3;
  const right = await post(PW);
  assert.equal(right.headers.get('location'), '/agent.html?room=r1');
  const cookie = pair(right.headers.get('set-cookie'));
  assert.equal(await (await go('/agent.html?room=r1', { headers: { cookie } })).text(), 'page');
  assert.equal((await post(PW, 'https://evil.com')).headers.get('location'), '/');
  assert.equal((await post('x'.repeat(20000))).status, 413);
});

test('a password of digits only asks for the number keys; any other for the usual keyboard', async t => {
  for (const [password, pin] of [['4821', '1'], ['48a1', null]]) {
    const auth = createAuth({ password, secret: 's' });
    const server = http.createServer((req, res) => auth.gate(req, res));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const pinOf = r => new URL(r.headers.get('location'), base).searchParams.get('pin');
    assert.equal(pinOf(await fetch(base + '/', { redirect: 'manual' })), pin);
    assert.equal(pinOf(await fetch(base + '/login', { method: 'POST', body: 'password=no', redirect: 'manual' })), pin, 'after a wrong one too');
  }
});

test('the customer page gives a browser its own secret, and leaves one it has', async () => {
  const auth = createAuth({ password: 'p', secret: 's' });
  const visit = async cookie => { let set; assert.equal(await auth.gate({ method: 'GET', url: '/customer.html?room=x', headers: { cookie } }, { setHeader: (k, v) => { set = v; } }), false); return set; };
  const set = await visit();
  assert.match(set, /^guest=[0-9a-f-]{36}; .*HttpOnly; Secure; SameSite=Lax$/);
  const mine = set.split(';')[0];
  assert.equal(auth.guestOf(mine), mine.slice(6));
  assert.equal((await visit('a=1; ' + mine)).split(';')[0], mine);
  assert.notEqual((await visit()).split(';')[0], mine);
  assert.notEqual(auth.guestOf(''), auth.guestOf(''), 'without one: nobody else');
});

test('an agent with a name of their own logs in with it; guesses count together with the others', async () => {
  const auth = make({ known: h => h === 'mine', personal: async (n, p) => (n === 'lee' && p === 'own' ? 'agent_id=1' : null) });
  assert.equal(auth.isAgent('mine'), true);
  assert.deepEqual(await auth.loginAs('lee', 'own'), { result: 'ok', cookie: 'agent_id=1' });
  const many = await Promise.all(Array.from({ length: 8 }, () => auth.loginAs('lee', 'no')));
  assert.deepEqual(many.map(r => r.result).sort(), [...Array(3).fill('locked'), ...Array(5).fill('wrong')], 'many at once are many guesses');
  assert.equal((await auth.loginAs('lee', 'own')).result, 'locked');
  assert.equal(auth.login(PW), 'locked');
});
