import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuard, clientIp, originFor, gatewayIn } from '../guard.js';

const H = 3600e3, file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')), 'logins.json');
const setup = (f = file()) => { const t = { now: 1e12 }; return { t, f, guard: createGuard({ file: f, now: () => t.now }) }; };
const miss = (g, ip, n) => { for (let i = 0; i < n; i++) g.wrong(ip); };

test('five wrong ones close an address: an hour, then a day, then a week each time', () => {
  const { t, guard } = setup();
  guard.right('1.1.1.1'); // known, so that only its own count matters here
  for (const hours of [1, 24, 168, 168]) {
    miss(guard, '1.1.1.1', 4);
    assert.equal(guard.wait('1.1.1.1'), 0);
    miss(guard, '1.1.1.1', 1);
    assert.equal(guard.wait('1.1.1.1'), hours * H);
    assert.equal(guard.wait('2.2.2.2'), 0, 'nobody else');
    t.now += hours * H - 1; assert.equal(guard.wait('1.1.1.1'), 1);
    t.now += 1; assert.equal(guard.wait('1.1.1.1'), 0);
  }
});

test('a right one clears the count, not how long the next closing is', () => {
  const { t, guard } = setup();
  guard.right('1.1.1.1'); miss(guard, '1.1.1.1', 4); guard.right('1.1.1.1'); miss(guard, '1.1.1.1', 4);
  assert.equal(guard.wait('1.1.1.1'), 0);
  miss(guard, '1.1.1.1', 1); t.now += H; guard.right('1.1.1.1'); miss(guard, '1.1.1.1', 5);
  assert.equal(guard.wait('1.1.1.1'), 24 * H);
});

test('ten wrong ones in a day from ever new addresses close the login to strangers, not to addresses that got in before', () => {
  const { t, guard } = setup();
  guard.right('9.9.9.9');
  for (let i = 0; i < 10; i++) { assert.equal(guard.wait(`3.3.3.${i}`), 0); guard.wrong(`3.3.3.${i}`); t.now += 1000; }
  assert.ok(guard.wait('4.4.4.4') > 23 * H);
  assert.equal(guard.wait('9.9.9.9'), 0);
  t.now += 24 * H;
  assert.equal(guard.wait('4.4.4.4'), 0);
});

test('a restart forgets nothing, and a broken file opens nothing but the start', () => {
  const { f, t, guard } = setup();
  miss(guard, '1.1.1.1', 5);
  assert.equal(createGuard({ file: f, now: () => t.now }).wait('1.1.1.1'), H);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  fs.writeFileSync(f, '{'); assert.equal(createGuard({ file: f, now: () => t.now }).wait('1.1.1.1'), 0);
});

test('one home has a whole /64 of IPv6: it counts as one address', () => {
  const { guard } = setup();
  for (let i = 1; i <= 5; i++) guard.wrong(`2001:db8:1:2::${i}`);
  assert.equal(guard.wait('2001:db8:1:2:ffff::9'), H);
  assert.equal(guard.wait('2001:db8:1:3::1'), 0);
  miss(guard, '::ffff:5.5.5.5', 5); assert.ok(guard.wait('5.5.5.5') > 0, 'IPv4 written as IPv6');
});

const asks = (from, host, said) => ({ socket: { remoteAddress: from }, headers: { ...(host && { 'x-forwarded-host': host }), ...(said && { 'x-forwarded-for': said }) } });
const front = { gateway: '172.18.0.1', publicUrl: 'https://call.example.com/' };

test('who asks: what a request says about itself is believed only by the way our proxy takes, and for the public name', () => {
  assert.equal(clientIp(asks('::ffff:172.18.0.1', 'call.example.com', '6.6.6.6, 1.2.3.4'), front), '1.2.3.4', 'the last one: what comes before is what the visitor claims');
  assert.equal(clientIp(asks('8.8.8.8', 'call.example.com', '1.2.3.4'), front), '8.8.8.8', 'another way in');
  assert.equal(clientIp(asks('172.18.0.1', 'other.example.com', '1.2.3.4'), front), '172.18.0.1');
  assert.equal(clientIp(asks('172.18.0.1', 'call.example.com'), front), '172.18.0.1');
  for (const none of [undefined, {}, { gateway: null, publicUrl: 'https://call.example.com' }, { gateway: '172.18.0.1', publicUrl: '' }]) assert.equal(clientIp(asks('172.18.0.1', 'call.example.com', '1.2.3.4'), none), '172.18.0.1');
});

test('whoever came through the proxy stays at the public address, phones on the tailnet at our own', () => {
  const own = 'https://pc.ts.net:8443';
  assert.equal(originFor(asks('::ffff:172.18.0.1', 'call.example.com', '1.2.3.4'), front, own), 'https://call.example.com');
  assert.equal(originFor(asks('172.18.0.1'), front, own), own);
  assert.equal(originFor(asks('172.18.0.1'), {}, null), null);
});

test('the way in is found by itself', () => {
  assert.equal(gatewayIn('Iface\tDestination\tGateway\neth1\t004D1EAC\t00000000\neth0\t00000000\t010012AC\t0003'), '172.18.0.1');
  assert.equal(gatewayIn('Iface\tDestination\tGateway\n'), null);
});
