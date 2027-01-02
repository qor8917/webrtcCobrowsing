import { test } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import { createDecipheriv, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { appleAccount, createApplePush, pushToApps } from '../apns.js';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const account = { key: privateKey, keyId: 'K123456789', teamId: 'T123456789', topic: 'app.x.voip' };
const app = { token: 'ab'.repeat(32), key: randomBytes(32).toString('base64'), ios: 'sandbox' };
const open = m => {
  const b = Buffer.from(m, 'base64'), d = createDecipheriv('aes-256-gcm', Buffer.from(app.key, 'base64'), b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]));
};
async function setup(t, answer = () => [200]) {
  const got = []; let clock = 1.7e12;
  const server = http2.createServer();
  server.on('stream', (s, headers) => {
    let body = '';
    s.on('data', d => { body += d; }).on('end', () => {
      got.push({ headers, body: JSON.parse(body) });
      const [status, reason] = answer(got.length);
      s.respond({ ':status': status }); s.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  await new Promise(f => server.listen(0, '127.0.0.1', f));
  const host = `http://127.0.0.1:${server.address().port}`;
  const push = createApplePush(account, { hosts: { sandbox: host, production: 'http://127.0.0.1:1' }, now: () => clock });
  t.after(() => { push.close(); server.close(); });
  return { push, got, later: ms => { clock += ms; }, clock: () => clock };
}

test('wakes the iPhone as a call; whose it is can be read by that phone only', async t => {
  const { push, got, clock } = await setup(t);
  assert.equal(await push(app, { type: 'ring', call: 'c', as: 'agent', name: '김고객' }, 300_000), 'ok');
  const { headers: h, body } = got[0];
  assert.equal(h[':path'], `/3/device/${app.token}`);
  assert.deepEqual([h['apns-push-type'], h['apns-topic'], h['apns-priority']], ['voip', 'app.x.voip', '10']);
  // it is said again every 20 seconds: an older one must not ring a phone that comes back later
  assert.equal(Number(h['apns-expiration']), clock() / 1000 + 30);
  const [head, claims, sig] = h.authorization.replace('bearer ', '').split('.');
  assert.ok(createVerify('SHA256').update(`${head}.${claims}`).verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, sig, 'base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: account.keyId });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { iss: account.teamId, iat: clock() / 1000 });
  assert.ok(!JSON.stringify(body).includes('김고객'));
  assert.deepEqual(open(body.m), { type: 'ring', call: 'c', as: 'agent', name: '김고객' });
});

test('that it is over matters only now: a phone that is off must not be woken by it later', async t => {
  const { push, got } = await setup(t);
  await push(app, { type: 'end', call: 'c' }, 600_000);
  assert.equal(got[0].headers['apns-expiration'], '0');
});

test('one signature serves for a while: Apple refuses new ones too often, and old ones', async t => {
  const { push, got, later } = await setup(t);
  await push(app, { type: 'ring' }, 1000); await push(app, { type: 'ring' }, 1000);
  later(51 * 60_000);
  await push(app, { type: 'ring' }, 1000);
  const [a, b, c] = got.map(g => g.headers.authorization);
  assert.equal(a, b); assert.notEqual(b, c);
});

test('an app that was removed is gone; other trouble is an error', async t => {
  const answers = [[410, 'Unregistered'], [400, 'BadDeviceToken'], [403, 'InvalidProviderToken'], [503, 'ServiceUnavailable']];
  const { push } = await setup(t, n => answers[n - 1]);
  assert.equal(await push(app, { type: 'ring' }, 1000), 'gone');
  assert.equal(await push(app, { type: 'ring' }, 1000), 'gone');
  await assert.rejects(push(app, { type: 'ring' }, 1000), /403 InvalidProviderToken/);
  await assert.rejects(push(app, { type: 'ring' }, 1000), /503/);
  await assert.rejects(push({ ...app, ios: 'production' }, { type: 'ring' }, 1000), 'nobody there');
});

test("Apple's key is known by its file name", () => {
  const files = { 'AuthKey_ABCDE12345.p8': 'pem', 'phone.json': '{}' }, read = f => files[f];
  assert.deepEqual(appleAccount(Object.keys(files), read, 'T123456789'), { key: 'pem', keyId: 'ABCDE12345', teamId: 'T123456789', topic: 'app.cobrowse.cobrowseApp.voip' });
  assert.equal(appleAccount(Object.keys(files), read, ''), null);
  assert.equal(appleAccount(['phone.json'], read, 'T123456789'), null);
});

test('each app by its own way, and only what can be reached counts', async () => {
  const google = async () => 'google', apple = async () => 'apple';
  const both = pushToApps(google, apple), one = pushToApps(google, null);
  assert.equal(await both.push({ token: 't' }), 'google');
  assert.equal(await both.push(app), 'apple');
  assert.deepEqual([one.reaches({ token: 't' }), one.reaches(app), both.reaches(app)], [true, false, true]);
  assert.equal(pushToApps(null, null).push, null);
});
