import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCerts } from '../tls.js';

test('the trusted certificate is used for its own name only, may come later, and is picked up when renewed', t => {
  try { execFileSync('openssl', ['version']); } catch { return t.skip('no openssl here'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-')); let now = 0;
  const cert = (prefix, san) => execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=x', '-addext', 'subjectAltName=' + san,
    '-keyout', `${dir}/${prefix}key.pem`, '-out', `${dir}/${prefix}cert.pem`], { stdio: 'ignore' });
  const pick = host => { let got; certs.options.SNICallback(host, (e, c) => { got = c; }); return got; };
  cert('', 'IP:127.0.0.1');
  const certs = createCerts(dir, { now: () => now });
  assert.equal(certs.name(), null);
  cert('ts-', 'DNS:pc.tail.ts.net'); now += 61e3;
  assert.equal(certs.name(), 'pc.tail.ts.net');
  const first = pick('pc.tail.ts.net');
  assert.ok(first);
  assert.equal(pick('other'), undefined);
  cert('ts-', 'DNS:pc.tail.ts.net'); now += 61e3;
  assert.notEqual(pick('pc.tail.ts.net'), first);
  fs.rmSync(dir, { recursive: true });
});
