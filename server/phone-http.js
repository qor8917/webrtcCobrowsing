import { sendNotification } from 'web-push';

// push services: 404 and 410 mean that the browser there no longer wants any
export const createPush = vapid => async (sub, message) => {
  try {
    await sendNotification(sub, JSON.stringify(message), { TTL: message.type === 'ring' ? 10 : 600, urgency: 'high', timeout: 8000,
      vapidDetails: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey } });
    return 'ok';
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) return 'gone';
    throw new Error(String(e.statusCode ?? e.message));
  }
};

// /api/...: true when the request was one of these. Cookies are SameSite=Lax: another site's page can't act as someone.
export const createPhoneApi = ({ phone, isAgent, publicKey, origin, photos = () => false }) => async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return false;
  const what = url.pathname.slice(5), as = url.searchParams.get('as') === 'agent' ? 'agent' : 'customer';
  const out = (status, body, cookie) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(cookie && { 'set-cookie': cookie }) }); res.end(JSON.stringify(body)); return true; };
  const person = phone.who(as, req.headers.cookie);
  if (req.method === 'GET') {
    if (what === 'invite') { const i = phone.inviter(url.searchParams.get('code')); return out(i ? 200 : 404, i ?? {}); }
    if (what !== 'me') return out(404, {});
    const base = { origin: origin(req), key: publicKey };
    if (!person) return out(as === 'agent' && !isAgent(req.headers.cookie) ? 401 : 200, { ...base, nobody: true });
    return out(200, { ...base, ...phone.me(as, person, req.headers['user-agent']), photos: as === 'agent' && photos(req.headers.cookie) }, phone.cookie(as, person.id));
  }
  if (req.method !== 'POST') return out(405, {});
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 4096) { res.writeHead(413, { connection: 'close' }); res.end(); return true; } }
  let body; try { body = JSON.parse(raw); } catch { /* below */ }
  if (!body || typeof body !== 'object') return out(400, {});
  const r = what === 'register' ? (isAgent(req.headers.cookie) ? await phone.register(body.name, body.password) : { status: 401, body: {} }) : phone.act(as, person, what, body);
  return out(r.status, r.body, r.cookie);
};
