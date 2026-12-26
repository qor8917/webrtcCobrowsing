import fs from 'node:fs';

// The agents' password may be four digits: only 10,000 to try. So few tries, and long waits after them, per address and for
// all strangers together (many addresses are cheap). Kept in a file: a restart gives no new tries.
const TRIES = 5, HOUR = 3600e3, WAITS = [1, 24, 168].map(h => h * HOUR);
const ALL = 10, DAY = 24 * HOUR, KEEP = 90 * DAY;

// one home has a whole /64 of IPv6
export function net(ip = '') {
  const v4 = ip.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (v4 || !ip.includes(':')) return v4 ?? ip;
  const [head, tail] = ip.toLowerCase().split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const all = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return all.slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// The proxy in front (Caddy on another PC) comes in over Tailscale, which replaces its address by our container's gateway, as
// it does for every phone on the tailnet. So: that way in, and the public name, which the proxy writes over whatever the
// visitor sent. From the internet there is no other way in (docker-compose.yml), and the tailnet is ours.
const viaProxy = (req, { gateway, publicUrl } = {}) => Boolean(gateway && publicUrl) && net(req.socket?.remoteAddress) === gateway && req.headers['x-forwarded-host'] === new URL(publicUrl).host;

export function clientIp(req, front) {
  return (viaProxy(req, front) && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || net(req.socket?.remoteAddress);
}

// where the pages should be open: phones on the tailnet keep our own address when there is a public one as well
export const originFor = (req, front, own) => (viaProxy(req, front) ? new URL(front.publicUrl).origin : own);

// from /proc/net/route: the default one, its four bytes backwards in hex
export const gatewayIn = routes => routes.split('\n').map(l => l.split('\t')).find(([, to, via]) => to === '00000000' && via !== '00000000')?.[2].match(/../g).reverse().map(h => parseInt(h, 16)).join('.') ?? null;

export function createGuard({ file = null, now = Date.now } = {}) {
  let data = { ips: {}, strangers: [] }; // ips: { n: wrong since, closed: times, until, right: last time, at }; strangers: when
  if (file) try { const d = JSON.parse(fs.readFileSync(file)); if (d.ips && Array.isArray(d.strangers)) data = d; } catch (e) { if (e.code !== 'ENOENT') console.error('logins', e.message); }
  function save() {
    for (const [k, v] of Object.entries(data.ips)) if (now() - v.at > KEEP) delete data.ips[k];
    if (!file) return;
    try { fs.writeFileSync(file + '.new', JSON.stringify(data), { mode: 0o600 }); fs.renameSync(file + '.new', file); } catch (e) { console.error('logins', e.message); }
  }
  const of = ip => { const v = data.ips[net(ip)] ??= { n: 0, closed: 0, until: 0, right: 0 }; v.at = now(); return v; };

  return {
    // ms until this address may try again, 0: now
    wait(ip) {
      const v = data.ips[net(ip)], own = Math.max(0, (v?.until ?? 0) - now());
      if (own || v?.right) return own;
      data.strangers = data.strangers.filter(t => now() - t < DAY);
      return data.strangers.length >= ALL ? data.strangers.at(-ALL) + DAY - now() : 0;
    },
    wrong(ip) {
      const v = of(ip);
      if (!v.right) { data.strangers.push(now()); if (data.strangers.length === ALL) console.warn('login: closed to strangers for a day, too many wrong passwords'); }
      if (++v.n >= TRIES) { v.until = now() + WAITS[Math.min(v.closed, WAITS.length - 1)]; v.closed++; v.n = 0; console.warn('login: an address closed, time', v.closed); }
      save();
    },
    right(ip) { const v = of(ip); v.n = 0; v.right = now(); save(); },
  };
}
