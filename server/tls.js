import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';

// Two certificates: our own for the number addresses, and Tailscale's trusted one (scripts/ts-cert.sh) for the name it is
// for: only with that one do browsers allow notifications. It is renewed while we run, so look at the file now and then.
export function createCerts(dir, { now = Date.now, everyMs = 60_000 } = {}) {
  const read = f => fs.readFileSync(path.join(dir, f));
  let looked = -Infinity, seen = null, named = null;
  function trusted() {
    if (now() - looked < everyMs) return named;
    looked = now();
    try {
      const cert = read('ts-cert.pem');
      if (seen?.equals(cert)) return named;
      const name = new X509Certificate(cert).subjectAltName?.match(/DNS:([^,\s]+)/)?.[1];
      named = { name, context: tls.createSecureContext({ cert, key: read('ts-key.pem') }) };
      seen = cert;
    } catch (e) { if (e.code !== 'ENOENT') console.error('trusted certificate', e.message); }
    return named;
  }
  return {
    name: () => trusted()?.name ?? null,
    options: { key: read('key.pem'), cert: read('cert.pem'), SNICallback: (host, done) => { const t = trusted(); done(null, t && t.name === host ? t.context : undefined); } },
  };
}
