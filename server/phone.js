import fs from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Calling each other: who is who, whose customer is whose, which devices to ring, and the ringing itself (web push, again
// every few seconds: one push is one short sound; our app is woken by Firebase and then rings by itself). The call that follows is an ordinary room.
const hash = promisify(scrypt), DAYS = 180, INVITE_MS = 7 * 864e5;
const COOKIES = { agent: 'agent_id', customer: 'customer_id' };
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const other = role => (role === 'agent' ? 'customer' : 'agent');
const sha = s => createHash('sha256').update(s).digest('hex');
const nameOf = n => (typeof n === 'string' && !/[\p{C}]/u.test(n) && n.trim().length <= 30 ? n.trim() : '');
const pushable = e => { try { const u = new URL(e); return typeof e === 'string' && e.length < 1000 && u.protocol === 'https:' && !u.port && PUSH_HOSTS.test(u.hostname); } catch { return false; } };
const appOk = a => typeof a?.token === 'string' && /^[\w:-]{20,400}$/.test(a.token) && typeof a.key === 'string' && a.key.length === 44 && Buffer.from(a.key, 'base64').length === 32 && [undefined, 'sandbox', 'production'].includes(a.ios);
const no = (status, error) => ({ status, body: { error } }), ok = (body = {}, cookie) => ({ status: 200, body, cookie });

// push(sub, message), pushApp(app, message, ttlMs) -> 'gone' when that device is no longer there; occupied(room, role): is that side in the room now; isOpen(room): can one still go in; isOngoing(room): and nobody has left it; isOver(room): the customer ended it; hangUp(room, role): leave it for them
export function createPhone({ file, secret, push, pushApp = null, reaches = () => true, occupied, isOpen, isOngoing, isOver = () => false, hangUp, now = Date.now, ringMs = 5 * 60_000, everyMs = 10_000, appEvery = 2, lostMs = 20_000 }) {
  const data = { agents: [], customers: [], links: [], invites: [], devices: [], calls: [], ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {}) };
  const save = () => { fs.writeFileSync(file + '.new', JSON.stringify(data, null, 1), { mode: 0o600 }); fs.renameSync(file + '.new', file); };
  const people = { agent: data.agents, customer: data.customers };
  const live = new Map(); // calls that ring, are being held, or ended a moment ago
  const key = createHmac('sha256', secret).update('phone').digest();
  const sign = (role, id, exp) => createHmac('sha256', key).update(`${role}.${id}.${exp}`).digest('hex');

  function cookie(role, id) {
    const exp = now() + DAYS * 864e5;
    return `${COOKIES[role]}=${id}.${exp}.${sign(role, id, exp)}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
  }
  function who(role, header) {
    const value = (header ?? '').split(/;\s*/).find(c => c.startsWith(COOKIES[role] + '='))?.slice(COOKIES[role].length + 1);
    const [, id, exp, sig] = value?.match(/^([0-9a-f-]{36})\.(\d{1,16})\.([0-9a-f]{64})$/) ?? [];
    if (!sig || Number(exp) < now() || !timingSafeEqual(Buffer.from(sig), Buffer.from(sign(role, id, exp)))) return null;
    return people[role].find(p => p.id === id) ?? null;
  }

  async function register(name, password) {
    name = nameOf(name);
    if (!name || typeof password !== 'string' || password.length < 6 || password.length > 200) return no(400, 'bad');
    const salt = randomBytes(16).toString('hex'), pass = (await hash(password, salt, 32)).toString('hex');
    // the same letters, composed or not, are one name
    if (data.agents.some(a => a.name.normalize() === name.normalize())) return no(409, 'taken');
    const agent = { id: randomUUID(), name, salt, pass };
    data.agents.push(agent); save();
    return ok({}, cookie('agent', agent.id));
  }
  async function login(name, password) {
    const typed = nameOf(name), same = a => a.name.normalize() === typed.normalize();
    // as written first: two older accounts may differ in this alone, and each keeps its login
    const agent = data.agents.find(a => a.name === typed) ?? data.agents.find(same);
    const given = await hash(String(password), agent?.salt ?? 'nobody', 32);
    return agent && timingSafeEqual(given, Buffer.from(agent.pass, 'hex')) ? cookie('agent', agent.id) : null;
  }

  const linkOf = (role, me, id) => data.links.find(l => l[role] === me.id && l[other(role)] === id);
  // an agent sees the name they gave, a customer the agent's own
  const nameFor = (role, link) => (role === 'agent' ? link.name : data.agents.find(a => a.id === link.agent)?.name ?? '');
  const devicesOf = (role, id) => data.devices.filter(d => d.role === role && d.id === id);
  // a page that gets no push (Chrome on an iPhone) says every 2 seconds that it is open in front: it can ring, for as long as that goes on
  const here = new Map();
  const canRing = (role, id) => devicesOf(role, id).length > 0 || now() - (here.get(role + id) ?? -Infinity) < 8000;
  const is = (side, role, me) => side.role === role && side.id === me.id;
  const urlFor = (role, call) => `/${role}.html?room=${call.room}&phone=1`;

  function tell(call, message, except) {
    for (const d of devicesOf(call.to.role, call.to.id)) {
      if (d.sub && d.sub.endpoint === except) continue;
      const m = { ...message, call: call.id, as: call.to.role, name: call.name };
      if (d.app && (!pushApp || (m.type === 'ring' && call.rings % appEvery))) continue;
      (d.app ? pushApp(d.app, m, m.type === 'ring' ? ringMs - (now() - call.at) : 600_000) : push(d.sub, m)).then(r => {
        if (r !== 'gone') return;
        data.devices = data.devices.filter(x => x !== d); save();
      }).catch(e => console.error('push', e.message));
    }
  }
  function ring(call) {
    if (now() - call.at >= ringMs) return finish(call, 'missed');
    // the caller's page asks for the status every second: silence means its phone or network is gone
    if (now() - call.seen > lostMs) { call.lost = true; return finish(call, 'missed'); }
    tell(call, { type: 'ring' });
    call.rings++;
    call.timer = setTimeout(ring, Math.min(everyMs, Math.max(1, ringMs - (now() - call.at))), call);
  }
  function finish(call, state, except) {
    clearTimeout(call.timer);
    call.state = state; call.ended = now();
    tell(call, { type: 'end', reason: state === 'missed' ? 'missed' : 'elsewhere' }, except);
    data.calls = [{ from: { ...call.from }, to: { ...call.to }, at: call.at, result: state }, ...data.calls].slice(0, 500); save();
    console.log('phone', call.id.slice(0, 8), call.from.role, 'called:', state, Math.round((now() - call.at) / 1000) + 's');
  }
  const holds = (call, side) => call.state === 'ringing' || (call.state === 'accepted' && !isOver(call.room) && ((now() - call.ended < 15_000 && !side.back) || occupied(call.room, side.role)));
  const busy = (role, id) => [...live.values()].some(c => [c.from, c.to].some(s => s.role === role && s.id === id && holds(c, s)));

  // the call this person can go back into, e.g. after the phone's back button
  const current = (role, person, id, open = isOngoing) => [...live.values()].reverse().find(c => c.state === 'accepted' && open(c.room)
    && [[c.from, c.to], [c.to, c.from]].some(([a, b]) => is(a, role, person) && linkOf(role, person, b.id) && (!id || b.id === id)));

  // iPhones and Macs are named in the other side's list: most of them ring only while the page is open
  function me(role, person, ua = '') {
    const kind = /iPhone/.test(ua) ? 'iPhone' : /Macintosh/.test(ua) ? 'Mac' : null;
    if (kind && !person.on?.includes(kind)) { person.on = [...person.on ?? [], kind].sort(); save(); }
    // looking at the list: no longer on the way into a room
    for (const c of live.values()) if (c.state === 'accepted') for (const s of [c.from, c.to]) if (is(s, role, person)) s.back = true;
    const calls = data.calls.filter(c => is(c.from, role, person) || is(c.to, role, person)).slice(0, 100).map(c => {
      const mine = is(c.from, role, person), link = linkOf(role, person, (mine ? c.to : c.from).id);
      return { name: link ? nameFor(role, link) : '(지운 사람)', mine, at: c.at, result: c.result };
    });
    const r = [...live.values()].find(c => c.state === 'ringing' && is(c.to, role, person));
    const c = current(role, person);
    return { name: role === 'agent' ? person.name : null, current: c ? { name: nameFor(role, linkOf(role, person, (is(c.from, role, person) ? c.to : c.from).id)), url: urlFor(role, c) } : null, ringing: r ? { call: r.id, name: r.name } : null, calls,
      people: data.links.filter(l => l[role] === person.id).map(l => {
        const id = l[other(role)], { on } = people[other(role)].find(p => p.id === id) ?? {};
        return { id, name: nameFor(role, l), ready: canRing(other(role), id), ...(on && { on }) };
      }) };
  }

  const actions = {
    invite(role, person, { name }) {
      if (role !== 'agent') return no(403, 'agent');
      if (!(name = nameOf(name))) return no(400, 'bad');
      const code = randomBytes(16).toString('hex');
      data.invites = [...data.invites.filter(i => i.until > now()), { code: sha(code), agent: person.id, name, until: now() + INVITE_MS }]; save();
      return ok({ code });
    },
    join(role, person, { code }) {
      const invite = invited(code);
      if (role !== 'customer' || !invite) return no(404, 'invite');
      if (!person) data.customers.push(person = { id: randomUUID() });
      data.invites = data.invites.filter(i => i !== invite);
      const old = linkOf('customer', person, invite.agent);
      if (old) old.name = invite.name; else data.links.push({ agent: invite.agent, customer: person.id, name: invite.name });
      save();
      return ok({}, cookie('customer', person.id));
    },
    device(role, person, { sub, app, off }) {
      if (app) {
        if (!appOk(app)) return no(400, 'bad');
        const same = d => d.app?.token === app.token && d.role === role, mine = devicesOf(role, person.id).filter(d => !same(d)).slice(-9);
        const next = [...data.devices.filter(d => !same(d) && !(d.role === role && d.id === person.id)), ...mine, ...(off === true || !reaches(app) ? [] : [{ role, id: person.id, app: { token: app.token, key: app.key, ...(app.ios && { ios: app.ios }) } }])];
        if (JSON.stringify(next) !== JSON.stringify(data.devices)) { data.devices = next; save(); }
        return ok();
      }
      if (!pushable(sub?.endpoint) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string' || sub.keys.p256dh.length + sub.keys.auth.length > 300) return no(400, 'bad');
      const mine = devicesOf(role, person.id).filter(d => d.sub?.endpoint !== sub.endpoint).slice(-9);
      data.devices = [...data.devices.filter(d => !(d.role === role && (d.id === person.id || d.sub?.endpoint === sub.endpoint))), ...mine,
        { role, id: person.id, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } }]; save();
      return ok();
    },
    here(role, person) {
      here.set(role + person.id, now());
      return ok();
    },
    // the app was closed before its browser had written the cookie down; its ringing key is as secret, and only that phone has it
    recover(role, person, { app }) {
      if (!appOk(app)) return no(400, 'bad');
      const d = data.devices.find(d => d.role === role && d.app?.token === app.token), known = d && people[role].find(p => p.id === d.id);
      if (!known || !timingSafeEqual(Buffer.from(d.app.key, 'base64'), Buffer.from(app.key, 'base64'))) return no(404, 'nobody');
      return ok({}, cookie(role, known.id));
    },
    remove(role, person, { id }) {
      const link = linkOf(role, person, id);
      for (const c of live.values()) if (link && c.state === 'ringing' && [c.from.id, c.to.id].every(x => x === person.id || x === id)) finish(c, 'missed');
      data.links = data.links.filter(l => l !== link); save();
      return ok();
    },
    call(role, person, { to }) {
      const link = linkOf(role, person, to), back = other(role);
      if (!link) return no(404, 'nobody');
      const theirs = [...live.values()].find(c => c.state === 'ringing' && is(c.to, role, person) && c.from.id === to);
      if (theirs) return actions.answer(role, person, { call: theirs.id, accept: true }); // calling each other
      const still = current(role, person, to, isOpen);
      if (still && occupied(still.room, back)) return ok({ url: urlFor(role, still) }); // they are waiting in there
      for (const [id, c] of live) if (c.ended && now() - c.ended > 60_000 && !isOpen(c.room) && !holds(c, c.from) && !holds(c, c.to)) live.delete(id);
      if (busy(role, person.id) || busy(back, to)) return no(409, 'busy');
      if (data.calls.filter(c => is(c.from, role, person) && c.to.id === to && now() - c.at < 60_000).length >= 3) return no(429, 'slow');
      const call = { id: randomUUID(), room: randomUUID(), from: { role, id: person.id }, to: { role: back, id: to }, name: nameFor(back, link), state: 'ringing', at: now(), seen: now(), rings: 0 };
      live.set(call.id, call);
      ring(call);
      return ok({ call: call.id, ready: canRing(back, to) }); // not ready: it rings once they open their page
    },
    status(role, person, { call: id }) {
      const call = live.get(id);
      if (!call || !(is(call.from, role, person) || is(call.to, role, person))) return no(404, 'nobody');
      if (is(call.from, role, person)) call.seen = now();
      return ok({ state: call.state, ...(call.lost && { lost: true }), ...(call.state === 'accepted' && { url: urlFor(role, call) }) });
    },
    answer(role, person, { call: id, accept, endpoint }) {
      const call = live.get(id);
      if (!call || !is(call.to, role, person)) return no(404, 'nobody');
      if (call.state !== 'ringing') return no(410, 'over');
      finish(call, accept === true ? 'accepted' : 'declined', endpoint);
      return ok(accept === true ? { url: urlFor(role, call) } : {});
    },
    // what became of a push, as the browser tells (web/sw.js, phone.html): without it nobody knows whether it ever got there
    rang(role, person, { call: id, by, pages, shown, permission, logo }) {
      const call = live.get(id);
      if (!call || !is(call.to, role, person)) return no(404, 'nobody');
      console.log(`push ${call.id.slice(0, 8)} ${role} arrived: ${by === 'worker' ? by : 'page'}, pages in front ${Number.isInteger(pages) ? pages : '?'}, notification ${shown === true ? '' : 'NOT '}shown, permission ${['granted', 'denied', 'default'].includes(permission) ? permission : '?'}${['drawn', 'picture', 'reduced motion'].includes(logo) ? `, logo ${logo}` : ''}`);
      return ok();
    },
    hangup(role, person) {
      for (const c of live.values()) {
        if (c.state === 'accepted' && isOngoing(c.room) && [c.from, c.to].some(s => is(s, role, person))) hangUp(c.room, role).catch(e => console.error('hang up', e.message));
      }
      return ok();
    },
    cancel(role, person, { call: id }) {
      const call = live.get(id);
      if (!call || !is(call.from, role, person)) return no(404, 'nobody');
      if (call.state === 'ringing') finish(call, 'missed');
      return ok();
    },
  };
  const invited = code => (typeof code === 'string' ? data.invites.find(i => i.code === sha(code) && i.until > now()) : undefined);

  function act(role, person, what, body) {
    if (!Object.hasOwn(actions, what)) return no(404, 'what');
    if (!person && what !== 'join' && what !== 'recover') return no(401, 'login');
    return actions[what](role, person, body);
  }
  // before joining: whose invite it is
  const inviter = code => { const i = invited(code); return i ? { agent: data.agents.find(a => a.id === i.agent)?.name } : null; };

  return { who, cookie, register, login, me, act, inviter };
}
