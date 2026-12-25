import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

// One password for all agents. A login is a signed cookie, nothing is kept here: a restart logs nobody out,
// a changed password logs everybody out. Customers need none: their invite link names a room an agent has open.
const COOKIE = 'agent', HOURS = 12;
const MAX_WRONG = 10, WINDOW_MS = 60_000; // guesses a minute, all together: behind a relay everyone has one address
const MAX_BODY = 4096;
const AGENT_PAGES = new Set(['/', '/index.html', '/agent.html']);

// where to after the login: our own agent pages only, never another site
export const safeNext = next => (/^\/(index\.html|agent\.html(\?room=[A-Za-z0-9-]{1,64})?)?$/.test(next ?? '') && !/[\r\n]/.test(next) ? next : '/');

const same = (a, b) => { const h = v => createHash('sha256').update(v).digest(); return timingSafeEqual(h(a), h(b)); };

export function createAuth({ password, secret, now = Date.now }) {
  if (!password || !secret) throw new Error('AGENT_PASSWORD and SESSION_SECRET must be set');
  const key = createHmac('sha256', secret).update(password).digest();
  const sign = exp => createHmac('sha256', key).update(String(exp)).digest('hex');
  const pin = /^\d+$/.test(password) ? '&pin=1' : ''; // the page then shows a phone's number keys
  let wrong = []; // when

  function login(given) {
    wrong = wrong.filter(t => now() - t < WINDOW_MS);
    if (wrong.length >= MAX_WRONG) return 'locked';
    if (same(String(given), password)) return 'ok';
    wrong.push(now());
    return 'wrong';
  }

  function cookie() {
    const exp = now() + HOURS * 3600e3;
    return `${COOKIE}=${exp}.${sign(exp)}; Path=/; Max-Age=${HOURS * 3600}; HttpOnly; Secure; SameSite=Lax`;
  }

  function isAgent(header) {
    const value = (header ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    const [, exp, sig] = value?.match(/^(\d{1,16})\.([0-9a-f]{64})$/) ?? [];
    return Boolean(sig) && same(sig, sign(exp)) && Number(exp) > now();
  }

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
      const form = new URLSearchParams(body), next = safeNext(form.get('next')), result = login(form.get('password') ?? '');
      if (result === 'ok') return go(next, { 'set-cookie': cookie() });
      console.log('login', result);
      return go(`/login.html?next=${encodeURIComponent(next)}&error=${result}${pin}`);
    }
    if (!AGENT_PAGES.has(page) || isAgent(req.headers.cookie)) return false;
    return go('/login.html?next=' + encodeURIComponent(safeNext(page + url.search)) + pin);
  }

  return { login, cookie, isAgent, gate };
}
