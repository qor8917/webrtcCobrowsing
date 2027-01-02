import { createCipheriv, createSign, randomBytes } from 'node:crypto';

// Only the phone and this server have the key
export function seal(key, message) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  return Buffer.concat([iv, c.update(JSON.stringify(message)), c.final(), c.getAuthTag()]).toString('base64');
}

// Wakes our app on a phone where it is closed (Firebase Cloud Messaging). account: the service account's key file.
// Google carries the message, so what it says is encrypted with a key that only the phone and this server have.
export function createAppPush(account, { fetch = globalThis.fetch, now = Date.now } = {}) {
  let login = null;
  async function bearer() {
    if (login && login.until > now()) return login.token;
    const part = o => Buffer.from(JSON.stringify(o)).toString('base64url'), iat = Math.floor(now() / 1000);
    const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: account.token_uri, iat, exp: iat + 3600 })}`;
    const r = await fetch(account.token_uri, { method: 'POST', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${text}.${createSign('RSA-SHA256').update(text).sign(account.private_key, 'base64url')}` }) });
    if (!r.ok) throw new Error(`firebase login ${r.status}`);
    const { access_token: token, expires_in: seconds } = await r.json();
    login = { token, until: now() + (seconds - 300) * 1000 };
    return token;
  }

  // 'gone' when the app is no longer on that phone. ttlMs: how long it still matters; only the latest waits for a phone that is offline
  return async ({ token, key }, message, ttlMs) => {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, { method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${await bearer()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, data: { m: seal(key, message) }, android: { priority: 'HIGH', ttl: `${Math.ceil(ttlMs / 1000)}s`, collapse_key: 'call' } } }) });
    if (r.ok) return 'ok';
    const why = (await r.json().catch(() => null))?.error?.details?.find(d => d.errorCode)?.errorCode;
    if (why === 'UNREGISTERED' || why === 'SENDER_ID_MISMATCH') return 'gone';
    if (r.status === 401) login = null;
    throw new Error(`firebase ${r.status} ${why ?? ''}`);
  };
}
