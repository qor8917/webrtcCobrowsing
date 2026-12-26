import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createAppPush } from '../fcm.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const account = { project_id: 'p1', client_email: 'me@p1', private_key: privateKey, token_uri: 'https://oauth2.googleapis.com/token' };
const app = { token: 't'.repeat(40), key: randomBytes(32).toString('base64') };
const open = m => {
  const b = Buffer.from(m, 'base64'), d = createDecipheriv('aes-256-gcm', Buffer.from(app.key, 'base64'), b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]));
};
function setup(answer = () => [200, {}]) {
  const calls = []; let clock = 1e12;
  const fetch = async (url, o) => {
    calls.push({ url, ...o });
    const [status, body] = url === account.token_uri ? [200, { access_token: 'a' + calls.length, expires_in: 3600 }] : answer();
    return { ok: status < 300, status, json: async () => body };
  };
  return { push: createAppPush(account, { fetch, now: () => clock }), calls, later: ms => { clock += ms; }, sent: () => calls.filter(c => c.url !== account.token_uri) };
}

test('wakes the app at once; whose call it is can be read by that phone only', async () => {
  const { push, calls, sent } = setup();
  assert.equal(await push(app, { type: 'ring', call: 'c', as: 'agent', name: '김고객' }, 300_000), 'ok');
  const [h, p, sig] = new URLSearchParams(calls[0].body).get('assertion').split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, sig, 'base64url'));
  assert.equal(sent()[0].url, 'https://fcm.googleapis.com/v1/projects/p1/messages:send');
  assert.equal(sent()[0].headers.authorization, 'Bearer a1');
  const { message } = JSON.parse(sent()[0].body);
  assert.deepEqual(message.android, { priority: 'HIGH', ttl: '300s', collapse_key: 'call' });
  assert.equal(message.token, app.token);
  assert.ok(!sent()[0].body.includes('김고객') && !message.notification);
  assert.deepEqual(open(message.data.m), { type: 'ring', call: 'c', as: 'agent', name: '김고객' });
});

test('one login serves many messages, until it runs out', async () => {
  const { push, calls, later } = setup();
  const logins = () => calls.filter(c => c.url === account.token_uri).length;
  await push(app, { type: 'ring' }, 1000); await push(app, { type: 'end' }, 1000);
  assert.equal(logins(), 1);
  later(3600_000);
  await push(app, { type: 'ring' }, 1000);
  assert.equal(logins(), 2);
});

test('an app that was removed is gone; other trouble is an error', async () => {
  const error = (status, errorCode) => () => [status, { error: { details: [{ errorCode }] } }];
  assert.equal(await setup(error(404, 'UNREGISTERED')).push(app, {}, 1000), 'gone');
  assert.equal(await setup(error(403, 'SENDER_ID_MISMATCH')).push(app, {}, 1000), 'gone');
  await assert.rejects(setup(error(503, 'UNAVAILABLE')).push(app, {}, 1000), /503/);
  await assert.rejects(setup(error(404, undefined)).push(app, {}, 1000), /404/, 'a wrong project must not make us forget every phone');
});
