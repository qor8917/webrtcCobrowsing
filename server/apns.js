import http2 from 'node:http2';
import { sign } from 'node:crypto';
import { seal } from './fcm.js';

// Wakes our app on an iPhone as a call does (PushKit): Google's way (fcm.js) cannot ring there. Needs a paid Apple account;
// a build without one never tells a token, and rings only while it is open.
const HOSTS = { sandbox: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' };
const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');

export function createApplePush({ key, keyId, teamId, topic }, { hosts = HOSTS, now = Date.now } = {}) {
  let login = null;
  const lines = new Map();
  // between 20 and 60 minutes old: Apple refuses others
  function bearer() {
    if (login && login.until > now()) return login.token;
    const text = `${part({ alg: 'ES256', kid: keyId })}.${part({ iss: teamId, iat: Math.floor(now() / 1000) })}`;
    login = { token: `${text}.${sign('SHA256', text, { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`, until: now() + 50 * 60_000 };
    return login.token;
  }
  function line(host) {
    const old = lines.get(host);
    if (old && !old.closed && !old.destroyed) return old;
    const made = http2.connect(host);
    const gone = () => { if (lines.get(host) === made) lines.delete(host); };
    made.on('error', gone).on('goaway', gone).on('close', gone);
    made.setTimeout(10 * 60_000, () => made.close());
    made.unref();
    lines.set(host, made);
    return made;
  }
  const post = (host, headers, body) => new Promise((done, fail) => {
    const session = line(host), stream = session.request({ ':method': 'POST', ...headers });
    let status, text = '';
    session.once('error', fail);
    stream.setTimeout(8000, () => { session.destroy(); fail(new Error('apple does not answer')); });
    stream.on('response', h => { status = h[':status']; }).on('data', d => { text += d; }).on('error', fail)
      .on('close', () => { session.off('error', fail); if (status) done({ status, text }); else fail(new Error('apple hung up')); });
    stream.end(body);
  });

  async function push({ token, key: phoneKey, ios }, message, ttlMs) {
    // the ring is said again every 20 seconds, and that it is over must not wake a phone that missed all of it
    const until = message.type === 'ring' ? Math.floor((now() + Math.min(ttlMs, 30_000)) / 1000) : 0;
    const { status, text } = await post(hosts[ios], { ':path': `/3/device/${token}`, authorization: `bearer ${bearer()}`, 'content-type': 'application/json',
      'apns-push-type': 'voip', 'apns-topic': topic, 'apns-priority': '10', 'apns-expiration': String(until) }, JSON.stringify({ m: seal(phoneKey, message) }));
    if (status === 200) return 'ok';
    let why = ''; try { why = JSON.parse(text).reason; } catch { /* the number says enough */ }
    if (status === 410 || why === 'BadDeviceToken') return 'gone';
    if (status === 403) login = null;
    throw new Error(`apple ${status} ${why}`);
  }
  push.close = () => { for (const l of lines.values()) l.destroy(); };
  return push;
}

/** The key as Apple hands it out: AuthKey_<its id>.p8. null without it, or without the team's id. */
export function appleAccount(files, read, teamId, bundle = 'app.cobrowse.cobrowseApp') {
  const file = files.find(f => /^AuthKey_[A-Z0-9]{10}\.p8$/.test(f));
  return file && teamId ? { key: read(file), keyId: file.slice(8, 18), teamId, topic: `${bundle}.voip` } : null;
}

export function pushToApps(google, apple) {
  const by = app => (app.ios ? apple : google);
  return { push: google || apple ? (app, ...rest) => by(app)?.(app, ...rest) ?? Promise.resolve('off') : null, reaches: app => Boolean(by(app)) };
}
