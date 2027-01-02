import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhone } from '../phone.js';

let dir, phone, pushed, apps, inRoom, openRooms, ongoing, isOver, hung, lee, kim, clock;
const sub = n => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/' + n, keys: { p256dh: 'p', auth: 'a' } });
const make = () => createPhone({ file: path.join(dir, 'phone.json'), secret: 's', now: () => clock,
  push: async (s, m) => { pushed.push([s.endpoint.split('/').at(-1), m.type, m.reason ?? m.name]); return s.endpoint.endsWith('dead') ? 'gone' : 'ok'; },
  pushApp: async (app, m, ttl) => { apps.push([app.token[0], m.type, m.reason ?? m.name, ttl]); return app.token[0] === 'd' ? 'gone' : 'ok'; },
  reaches: a => a.ios !== 'production',
  occupied: (room, role) => inRoom.has(role), isOpen: () => openRooms, isOngoing: () => ongoing, isOver: () => isOver, hangUp: async (room, role) => { hung.push(role); ongoing = false; } });
const pass = ms => { for (let t = 0; t < ms; t += 1000) { clock += 1000; mock.timers.tick(1000); } };
// the caller's page asks every second how it goes
const waiting = (ms, as, me, call) => { for (let t = 0; t < ms; t += 1000) { pass(1000); phone.act(as, me, 'status', { call }); } };
const cookieOf = set => set.split(';')[0];
const enrol = async (agent, name, as) => {
  const { body: { code } } = phone.act('agent', agent, 'invite', { name });
  const r = phone.act('customer', as ?? null, 'join', { code });
  return { r, code, who: phone.who('customer', cookieOf(r.cookie)) };
};

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-')); pushed = []; apps = []; inRoom = new Set(); openRooms = ongoing = false; hung = []; isOver = false; clock = 1e12;
  phone = make();
  lee = phone.who('agent', cookieOf((await phone.register('이상담', '123456')).cookie));
  kim = (await enrol(lee, '김고객')).who;
  phone.act('agent', lee, 'device', { sub: sub('lee') });
  phone.act('customer', kim, 'device', { sub: sub('kim') });
});
afterEach(() => { mock.timers.reset(); fs.rmSync(dir, { recursive: true }); });

test('an agent signs up once with a name and a password of their own, and logs in with them', async () => {
  assert.equal((await phone.register('이상담', '999999')).status, 409);
  assert.equal((await phone.register(' ', '999999')).status, 400);
  assert.equal((await phone.register('박상담', '123')).status, 400);
  assert.ok(await phone.login('이상담', '123456'));
  assert.equal(await phone.login('이상담', '4321'), null);
  assert.equal(await phone.login('없는이', '1234'), null);
  assert.ok(!fs.readFileSync(path.join(dir, 'phone.json'), 'utf8').includes('1234"'));
});

test('a cookie is good for its own role and person only, and survives a restart', () => {
  const c = cookieOf(phone.cookie('customer', kim.id));
  assert.equal(make().who('customer', c).id, kim.id);
  assert.equal(phone.who('agent', c.replace('customer=', 'agent_id=')), null);
  assert.equal(phone.who('customer', c.slice(0, -1) + (c.endsWith('0') ? '1' : '0')), null);
  assert.equal(phone.who('customer', undefined), null);
});

test('an invite works once and for a week; a customer with two agents stays one person', async () => {
  const { code } = await enrol(lee, '박고객');
  assert.equal(phone.act('customer', null, 'join', { code }).status, 404);
  const late = phone.act('agent', lee, 'invite', { name: '늦은이' }).body.code;
  clock += 8 * 864e5;
  assert.equal(phone.act('customer', null, 'join', { code: late }).status, 404);
  await phone.register('최상담', '567890');
  const choi = phone.who('agent', cookieOf(await phone.login('최상담', '567890')));
  assert.equal((await enrol(choi, '김씨', kim)).who.id, kim.id);
  assert.deepEqual(phone.me('customer', kim).people.map(p => p.name), ['이상담', '최상담']);
  assert.deepEqual(phone.me('agent', choi).people.map(p => p.name), ['김씨']);
});

test('the customer calls: only their agent rings, again and again, and after the answer both get the same room', async () => {
  await phone.register('최상담', '567890');
  const choi = phone.who('agent', cookieOf(await phone.login('최상담', '567890')));
  phone.act('agent', choi, 'device', { sub: sub('choi') });
  phone.act('agent', lee, 'device', { sub: sub('lee2') });
  const { call } = phone.act('customer', kim, 'call', { to: lee.id }).body;
  pass(20_000);
  assert.deepEqual([...new Set(pushed.map(p => p[0]))], ['lee', 'lee2']);
  assert.equal(pushed.filter(p => p[0] === 'lee').length, 3);
  assert.deepEqual(pushed[0], ['lee', 'ring', '김고객']);
  assert.equal(phone.me('agent', lee).ringing.call, call);
  pushed.length = 0;
  const a = phone.act('agent', lee, 'answer', { call, accept: true, endpoint: sub('lee2').endpoint }).body;
  assert.deepEqual(pushed, [['lee', 'end', 'elsewhere']]);
  const c = phone.act('customer', kim, 'status', { call }).body;
  assert.equal(c.state, 'accepted');
  assert.match(a.url, /^\/agent\.html\?room=[0-9a-f-]{36}&phone=1$/);
  assert.equal(c.url.replace('customer', 'agent'), a.url);
  pass(11_000);
  assert.equal(pushed.length, 1, 'no more ringing');
});

test('nobody answers: over after 5 minutes, missed for both; turned down is told as well', () => {
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  waiting(295_000, 'agent', lee, call);
  assert.equal(phone.act('agent', lee, 'status', { call }).body.state, 'ringing');
  waiting(6000, 'agent', lee, call);
  assert.equal(phone.act('agent', lee, 'status', { call }).body.state, 'missed');
  assert.deepEqual(pushed.at(-1), ['kim', 'end', 'missed']);
  assert.equal(phone.me('customer', kim).calls[0].result, 'missed');
  assert.equal(phone.act('customer', kim, 'answer', { call, accept: true }).status, 410);
  const two = phone.act('agent', lee, 'call', { to: kim.id }).body.call;
  phone.act('customer', kim, 'answer', { call: two, accept: false });
  assert.equal(phone.act('agent', lee, 'status', { call: two }).body.state, 'declined');
});

test('the caller hangs up: the ringing stops and it was a missed call', () => {
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  phone.act('agent', lee, 'cancel', { call });
  assert.deepEqual(pushed.at(-1), ['kim', 'end', 'missed']);
  pushed.length = 0; pass(11_000);
  assert.deepEqual(pushed, []);
});

test('someone in a call is busy, and free again after leaving; both calling each other are connected', async () => {
  const park = (await enrol(lee, '박고객')).who;
  phone.act('customer', park, 'device', { sub: sub('park') });
  const { call } = phone.act('customer', kim, 'call', { to: lee.id }).body;
  assert.equal(phone.act('customer', park, 'call', { to: lee.id }).body.error, 'busy');
  const met = phone.act('agent', lee, 'call', { to: kim.id }).body;
  assert.match(met.url, /^\/agent\.html/);
  assert.equal(phone.act('customer', kim, 'status', { call }).body.state, 'accepted');
  inRoom.add('agent'); clock += 60e3;
  assert.equal(phone.act('customer', park, 'call', { to: lee.id }).body.error, 'busy');
  inRoom.clear();
  assert.ok(phone.act('customer', park, 'call', { to: lee.id }).body.call);
});

test('a stranger, or call after call: refused', async () => {
  await phone.register('최상담', '567890');
  const choi = phone.who('agent', cookieOf(await phone.login('최상담', '567890')));
  assert.equal(phone.act('agent', choi, 'call', { to: kim.id }).status, 404);
  for (let i = 0; i < 3; i++) phone.act('agent', lee, 'cancel', phone.act('agent', lee, 'call', { to: kim.id }).body);
  assert.equal(phone.act('agent', lee, 'call', { to: kim.id }).body.error, 'slow');
  clock += 61e3;
  assert.ok(phone.act('agent', lee, 'call', { to: kim.id }).body.call);
});

test('only the two of a call can look at it, answer it or end it', async () => {
  const park = (await enrol(lee, '박고객')).who;
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  for (const what of ['status', 'answer', 'cancel']) assert.equal(phone.act('customer', park, what, { call, accept: true }).status, 404, what);
  assert.equal(phone.act('agent', lee, 'answer', { call, accept: true }).status, 404, 'not the caller');
  assert.equal(phone.act('customer', kim, 'cancel', { call }).status, 404, 'not the called');
});

test('removed by the customer: the agent can no longer call; not signed in: nothing works', () => {
  phone.act('customer', kim, 'remove', { id: lee.id });
  assert.equal(phone.act('agent', lee, 'call', { to: kim.id }).status, 404);
  assert.deepEqual(phone.me('agent', lee).people, []);
  for (const what of ['call', 'invite', 'device', 'status', 'answer', 'cancel', 'remove', 'nonsense']) assert.ok(phone.act('agent', null, what, {}).status >= 400, what);
  assert.equal(phone.act('customer', kim, 'invite', { name: 'x' }).status, 403);
});

test('only push services are ever contacted, and a device that is gone is forgotten', async () => {
  for (const endpoint of ['https://evil.com/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/', 'https://janus:8188/', 5]) {
    assert.equal(phone.act('customer', kim, 'device', { sub: { ...sub('x'), endpoint } }).status, 400, String(endpoint));
  }
  phone.act('customer', kim, 'remove', { id: 'nobody' });
  phone.act('customer', kim, 'device', { sub: sub('dead') });
  phone.act('agent', lee, 'call', { to: kim.id });
  await new Promise(r => setImmediate(r));
  pushed.length = 0; pass(9000); assert.equal(pushed.length, 0); pass(1000); // every ten seconds
  assert.deepEqual(pushed.map(p => p[0]), ['kim']);
});

test('a browser tells what became of a push: in the log, in our own words only, and only of a call to that person', t => {
  const lines = []; t.mock.method(console, 'log', (...x) => lines.push(x.join(' ')));
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body, id = call.slice(0, 8);
  assert.equal(phone.act('customer', kim, 'rang', { call, by: 'worker', pages: 0, shown: true, permission: 'granted' }).status, 200);
  phone.act('customer', kim, 'rang', { call, by: 'evil\nline', pages: 'x', shown: 'no', permission: 'evil' });
  assert.deepEqual(lines, [`push ${id} customer arrived: worker, pages in front 0, notification shown, permission granted`, `push ${id} customer arrived: page, pages in front ?, notification NOT shown, permission ?`]);
  lines.length = 0;
  for (const logo of ['drawn', 'picture', 'reduced motion', 'evil']) phone.act('customer', kim, 'rang', { call, by: 'page', pages: 1, shown: true, permission: 'granted', logo });
  assert.deepEqual(lines.map(l => l.split('granted')[1]), [', logo drawn', ', logo picture', ', logo reduced motion', '']);
  assert.equal(phone.act('agent', lee, 'rang', { call, by: 'worker' }).status, 404);
  assert.equal(phone.act('customer', kim, 'rang', { call: 'nothing' }).status, 404);
});

test('hung up within seconds and back at the list: free at once', () => {
  const { call } = phone.act('customer', kim, 'call', { to: lee.id }).body;
  phone.act('agent', lee, 'answer', { call, accept: true });
  inRoom.add('agent').add('customer'); inRoom.clear();
  assert.equal(phone.act('agent', lee, 'call', { to: kim.id }).body.error, 'busy', 'still on the way into the room');
  phone.me('agent', lee); phone.me('customer', kim);
  assert.ok(phone.act('agent', lee, 'call', { to: kim.id }).body.call);
});

test('the caller is gone (phone off, no network): the ringing stops within half a minute, a short gap does no harm', () => {
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  waiting(10_000, 'agent', lee, call);
  pass(15_000);
  assert.equal(phone.act('agent', lee, 'status', { call }).body.state, 'ringing');
  for (let i = 0; i < 25; i++) { pass(1000); phone.act('customer', kim, 'status', { call }); } // the called one asking is no sign of the caller
  assert.deepEqual(pushed.at(-1), ['kim', 'end', 'missed']);
  assert.deepEqual(phone.act('agent', lee, 'status', { call }).body, { state: 'missed', lost: true });
  pushed.length = 0; pass(11_000);
  assert.deepEqual(pushed, []);
});

test('out of a call that is still open: the list leads back in, and so does calling them; not once it is over', () => {
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  const { url } = phone.act('customer', kim, 'answer', { call, accept: true }).body;
  openRooms = ongoing = true; inRoom.add('agent'); clock += 120e3;
  assert.deepEqual(phone.me('customer', kim).current, { name: '이상담', url });
  assert.equal(phone.me('agent', lee).current.name, '김고객');
  assert.equal(phone.act('customer', kim, 'call', { to: lee.id }).body.url, url);
  openRooms = ongoing = false; inRoom.clear();
  assert.equal(phone.me('customer', kim).current, null);
  assert.ok(phone.act('customer', kim, 'call', { to: lee.id }).body.call, 'a new call');
});

test('out of a call by the back button: ending it from the list, and then nothing holds them any more', () => {
  const { call } = phone.act('agent', lee, 'call', { to: kim.id }).body;
  phone.act('customer', kim, 'answer', { call, accept: true });
  openRooms = ongoing = true; inRoom.add('agent');
  assert.ok(phone.me('customer', kim).current);
  assert.equal(phone.act('customer', kim, 'hangup', {}).status, 200);
  assert.deepEqual(hung, ['customer']);
  assert.equal(phone.me('customer', kim).current, null);
  assert.match(phone.act('customer', kim, 'call', { to: lee.id }).body.url, /customer/, 'the agent still sits in there: calling leads to them');
  phone.act('customer', kim, 'hangup', {});
  assert.equal(hung.length, 1, 'nothing left to end');
});

test('a call that ended within seconds holds nobody, even if their page still says so', () => {
  const { call } = phone.act('customer', kim, 'call', { to: lee.id }).body;
  phone.act('agent', lee, 'answer', { call, accept: true });
  isOver = true;
  assert.ok(phone.act('customer', kim, 'call', { to: lee.id }).body.call);
});

test('someone who allowed no notifications can be called: it rings once they open their page', async () => {
  const { who: park } = await enrol(lee, '박고객');
  phone.me('customer', park);
  assert.deepEqual(phone.me('agent', lee).people.find(p => p.name === '박고객'), { id: park.id, name: '박고객', ready: false });
  const { body } = phone.act('agent', lee, 'call', { to: park.id });
  assert.equal(body.ready, false);
  waiting(60_000, 'agent', lee, body.call);
  assert.equal(phone.me('customer', park).ringing.call, body.call);
  assert.ok(phone.act('customer', park, 'answer', { call: body.call, accept: true }).body.url);
});

test('the list names iPhones and Macs, also after a restart; other devices are not named', () => {
  const on = p => p.me('agent', lee).people[0].on;
  phone.me('customer', kim, 'Mozilla/5.0 (Linux; Android 17) Chrome/159');
  assert.equal(on(phone), undefined);
  phone.me('customer', kim, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/159');
  phone.me('customer', kim, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) CriOS/159');
  assert.deepEqual(on(phone), ['Mac', 'iPhone']);
  assert.deepEqual(on(make()), ['Mac', 'iPhone']);
});

const app = n => ({ token: n.repeat(40), key: Buffer.alloc(32, n).toString('base64') });
test('a page without push that says it is open in front can be called; a few seconds after it falls silent, no longer', async () => {
  const { who: park } = await enrol(lee, '박고객'), call = () => phone.act('agent', lee, 'call', { to: park.id });
  assert.equal(phone.act('customer', park, 'here', {}).status, 200);
  assert.equal(phone.me('agent', lee).people.find(p => p.id === park.id).ready, true);
  const { body } = call();
  assert.equal(body.ready, true);
  assert.equal(phone.me('customer', park).ringing.call, body.call);
  assert.ok(phone.act('customer', park, 'answer', { call: body.call, accept: true }).body.url);
  pass(60_000);
  assert.equal(phone.me('agent', lee).people.find(p => p.id === park.id).ready, false);
  assert.equal(phone.act('customer', null, 'here', {}).status, 401);
});

test('our app is woken when it is closed: once, and now and then again, until it is told that the call is over', async () => {
  const { who: park } = await enrol(lee, '박고객');
  assert.equal(phone.act('customer', park, 'device', { app: app('p') }).status, 200);
  assert.equal(phone.me('agent', lee).people.find(p => p.name === '박고객').ready, true);
  const { body: { call } } = phone.act('agent', lee, 'call', { to: park.id });
  assert.deepEqual(apps, [['p', 'ring', '이상담', 300_000]]);
  waiting(19_000, 'agent', lee, call);
  assert.equal(apps.length, 1, 'it rings by itself');
  waiting(2_000, 'agent', lee, call);
  assert.deepEqual(apps.slice(1), [['p', 'ring', '이상담', 280_000]], 'in case the first one got lost');
  phone.act('agent', lee, 'cancel', { call });
  assert.deepEqual(apps.at(-1).slice(0, 3), ['p', 'end', 'missed']);
  assert.equal(pushed.length, 0);
});

test('an app is one device however often it says so; without notifications, or removed, it is none', async () => {
  const { who: park } = await enrol(lee, '박고객');
  const ready = () => phone.me('agent', lee).people.find(p => p.name === '박고객').ready;
  const device = (a, off) => phone.act('customer', park, 'device', { app: a, off });
  device(app('p')); device(app('p'));
  phone.act('agent', lee, 'call', { to: park.id });
  assert.equal(apps.length, 1);
  device(app('p'), true);
  assert.equal(ready(), false);
  device(app('d'));
  pass(61_000); phone.act('agent', lee, 'call', { to: park.id });
  await new Promise(r => setImmediate(r));
  assert.equal(ready(), false, 'uninstalled');
  for (const bad of [{ token: 'x', key: app('p').key }, { token: app('p').token, key: 'short' }, { token: 'a b'.repeat(20), key: app('p').key }, {}, 5]) assert.equal(device(bad).status, 400, JSON.stringify(bad));
});

test('an iPhone with our app is kept with the way to it, and is no device where this server has none', async () => {
  const { who: park } = await enrol(lee, '박고객');
  const device = ios => phone.act('customer', park, 'device', { app: { ...app('p'), ios } }).status;
  const kept = () => JSON.parse(fs.readFileSync(path.join(dir, 'phone.json'))).devices.filter(d => d.id === park.id).map(d => d.app.ios);
  assert.equal(device('sandbox'), 200); assert.deepEqual(kept(), ['sandbox']);
  assert.equal(device('production'), 200); assert.deepEqual(kept(), [], 'it would never ring');
  assert.equal(device('http://elsewhere'), 400);
});

test('a phone that lost its cookie (the app was closed right after signing up) is known by its ringing key', async () => {
  const { who: park } = await enrol(lee, '박고객');
  phone.act('customer', park, 'device', { app: app('p') });
  const r = phone.act('customer', null, 'recover', { app: app('p') });
  assert.equal(phone.who('customer', cookieOf(r.cookie)).id, park.id);
  for (const wrong of [{ ...app('p'), key: app('q').key }, { ...app('q'), key: app('p').key }, { token: app('p').token }, null, { endpoint: sub('kim').endpoint }]) {
    const no = phone.act('customer', null, 'recover', { app: wrong });
    assert.ok(no.status >= 400 && !no.cookie, JSON.stringify(wrong));
  }
  assert.equal(phone.act('agent', null, 'recover', { app: app('p') }).status, 404, 'as who they are only');
});

test('a password of an agent\'s own has six characters at least', async () => {
  assert.equal((await phone.register('짧은이', '12345')).status, 400);
  assert.equal((await phone.register('긴이', '123456')).status, 200);
});

test('the history goes back a hundred calls, latest first', () => {
  for (let i = 0; i < 101; i++) { clock += 61_000; phone.act('agent', lee, 'cancel', phone.act('agent', lee, 'call', { to: kim.id }).body); }
  const { calls } = phone.me('customer', kim);
  assert.equal(calls.length, 100);
  assert.ok(calls[0].at > calls[99].at);
});

test('a name that is the same after NFC is taken, and accounts from before still log in as they did', async () => {
  const nfc = '한글'.normalize('NFC'), nfd = nfc.normalize('NFD');
  assert.equal((await phone.register(nfd, 'first password')).status, 200);
  assert.equal((await phone.register(nfc, 'second password')).status, 409);
  assert.ok(await phone.login(nfd, 'first password'));
  assert.ok(await phone.login(nfc, 'first password'));
  // two such accounts made before this rule: each name as written still gets its own
  const file = path.join(dir, 'phone.json'), data = JSON.parse(fs.readFileSync(file));
  assert.equal((await phone.register('other', 'second password')).status, 200);
  const made = JSON.parse(fs.readFileSync(file));
  made.agents.find(a => a.name === 'other').name = nfc;
  fs.writeFileSync(file, JSON.stringify(made));
  const again = make();
  assert.ok(await again.login(nfc, 'second password'));
  assert.ok(await again.login(nfd, 'first password'));
  assert.equal(await again.login(nfd, 'second password'), null);
});
