import { createGuard, clientIp } from './guard.js';
import { createHmac, createHash, timingSafeEqual, randomUUID } from 'node:crypto';

// One password for all agents. A login is a signed cookie, nothing is kept here: a restart logs nobody out,
// a changed password logs everybody out. Customers need none: their invite link names a room an agent has open, and the
// first browser that opens it is the customer's (its secret cookie, see rooms.js).
const COOKIE = 'agent', HOURS = 12;
const MAX_BODY = 4096;
const AGENT_PAGES = new Set(['/', '/index.html', '/agent.html']);

// where to after the login: our own agent pages only, never another site
export const safeNext = next => (/^\/(index\.html|agent\.html(\?room=[A-Za-z0-9-]{1,64}(&phone=1)?)?|phone\.html\?as=agent|photos\.html)?$/.test(next ?? '') && !/[\r\n]/.test(next) ? next : '/');

const same = (a, b) => { const h = v => createHash('sha256').update(v).digest(); return timingSafeEqual(h(a), h(b)); };

// known(cookie header), personal(name, password) -> cookie or null: agents with a name of their own (phone.js)
export function createAuth({ password, secret, now = Date.now, known = () => false, personal = async () => null, guard = createGuard({ now }), front = {} }) {
  if (!password || !secret) throw new Error('AGENT_PASSWORD and SESSION_SECRET must be set');
  const key = createHmac('sha256', secret).update(password).digest();
  const sign = exp => createHmac('sha256', key).update(String(exp)).digest('hex');
  const pin = /^\d+$/.test(password) ? '&pin=1' : ''; // the page then shows a phone's number keys

  function login(given, ip) {
    if (guard.wait(ip)) return 'locked';
    if (same(String(given), password)) { guard.right(ip); return 'ok'; }
    guard.wrong(ip);
    return 'wrong';
  }

  const checking = new Map(); // address -> the check before: one after the other, or many at once would be many guesses for one
  function loginAs(name, given, ip) {
    const mine = (checking.get(ip) ?? Promise.resolve()).then(async () => {
      if (guard.wait(ip)) return { result: 'locked' };
      const set = await personal(name, given);
      if (set) guard.right(ip); else guard.wrong(ip);
      return set ? { result: 'ok', cookie: set } : { result: 'wrong' };
    });
    const done = mine.catch(() => {}).then(() => { if (checking.get(ip) === done) checking.delete(ip); });
    checking.set(ip, done);
    return mine;
  }

  function cookie() {
    const exp = now() + HOURS * 3600e3;
    return `${COOKIE}=${exp}.${sign(exp)}; Path=/; Max-Age=${HOURS * 3600}; HttpOnly; Secure; SameSite=Lax`;
  }

  function isAgent(header) {
    if (known(header)) return true;
    const value = (header ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    const [, exp, sig] = value?.match(/^(\d{1,16})\.([0-9a-f]{64})$/) ?? [];
    return Boolean(sig) && same(sig, sign(exp)) && Number(exp) > now();
  }

  const guestIn = header => (header ?? '').match(/(?:^|;\s*)guest=([0-9a-f-]{36})(?:;|$)/)?.[1];
  const guestOf = header => guestIn(header) ?? randomUUID(); // no cookies: nobody we know, not even next time

  // Answers the login itself and turns away from the agent pages who isn't logged in. true: done with this request.
  async function gate(req, res) {
    const go = (location, headers) => { res.writeHead(303, { location, ...headers }); res.end(); return true; };
    let url, page;
    try { url = new URL(req.url, 'http://x'); page = decodeURIComponent(url.pathname); } catch { return false; } // static.js says 404
    if (page === '/login' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > MAX_BODY) { res.writeHead(413, { connection: 'close' }); res.end(); return true; }
      }
      const form = new URLSearchParams(body), next = safeNext(form.get('next')), name = form.get('name')?.trim(), given = form.get('password') ?? '', ip = clientIp(req, front);
      const { result, cookie: own } = name ? await loginAs(name, given, ip) : { result: login(given, ip) };
      if (result === 'ok') return go(next, { 'set-cookie': own ?? cookie() });
      console.log('login', result);
      return go(`/login.html?next=${encodeURIComponent(next)}&error=${result}${result === 'locked' ? `&wait=${Math.ceil(guard.wait(ip) / 60e3)}` : ''}${pin}`);
    }
    if (page === '/customer.html') res.setHeader('set-cookie', `guest=${guestOf(req.headers.cookie)}; Path=/; Max-Age=${HOURS * 3600}; HttpOnly; Secure; SameSite=Lax`);
    if (!AGENT_PAGES.has(page) || isAgent(req.headers.cookie)) return false;
    return go('/login.html?next=' + encodeURIComponent(safeNext(page + url.search)) + pin);
  }

  return { login, loginAs, cookie, isAgent, guestOf, gate };
}
