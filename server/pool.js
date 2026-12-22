// Warm pool: browser containers started ahead of time, so share-start doesn't wait for Docker + Chrome boot.
// A container joins the idle list only after it reports in (`pool-ready` with the token it was created with),
// and leaves it when its socket closes, it misses two health checks, it gets too old, or a share takes it.
// Containers are never reused: a share's container is removed when the share ends (rooms.js), not returned here.
export function createPool({
  docker, makeToken, size = 2, healthMs = 5000, claimTimeoutMs = 2000, startTimeoutMs = 60000,
  maxAgeMs = 30 * 60 * 1000, random = Math.random, maxContainers = Infinity,
}) {
  const starting = new Map(); // token -> { since, id } (id is null until Docker answers)
  const idle = [];            // [{ id, conn, since, maxAge, missed, pong }]
  const waiters = [];         // take() calls that found no idle container
  let timer = null, out = 0; // out: taken and not yet released (counted against maxContainers)
  const send = (conn, msg) => conn.send(JSON.stringify(msg));
  const remove = id => docker.removeContainer(id).catch(e => console.error('pool remove', e.message));

  async function spawn() {
    const token = makeToken();
    const s = { since: Date.now(), id: null };
    starting.set(token, s); // counted synchronously so refill() can't overshoot
    try { s.id = await docker.createBrowser({ token }); }
    catch (e) { starting.delete(token); return console.error('pool create', e.message); }
    if (!starting.has(token)) remove(s.id); // start timeout fired while Docker was still creating it
  }

  function refill() {
    for (let have = idle.length + starting.size; have < size + waiters.length && have + out < maxContainers; have++) spawn();
  }

  function retire(e, reason) {
    if (e.retired) return; // close, ping timeout and tick can all land on the same container
    e.retired = true;
    console.log('pool retire', e.id.slice(0, 12), reason);
    const i = idle.indexOf(e);
    if (i >= 0) idle.splice(i, 1);
    e.pong?.(false);
    e.conn.close();
    remove(e.id);
    refill();
  }

  function ping(e) {
    return new Promise(resolve => {
      const t = setTimeout(() => resolve(false), claimTimeoutMs);
      e.pong = ok => { clearTimeout(t); e.pong = null; resolve(ok); };
      send(e.conn, { type: 'health' });
    });
  }

  function tick() {
    const now = Date.now();
    for (const [token, s] of starting) {
      if (now - s.since > startTimeoutMs) { starting.delete(token); if (s.id) remove(s.id); }
    }
    for (const e of [...idle]) {
      if (now - e.since > e.maxAge) retire(e, 'too-old'); // long-idle Chrome slowly grows; swap it for a fresh one
      else if (e.missed >= 2) retire(e, 'no-health-reply');
      else { e.missed++; send(e.conn, { type: 'health' }); }
    }
    refill(); // also retries after a failed docker create
  }

  return {
    fill() { timer ??= setInterval(tick, healthMs); refill(); },
    stop() { clearInterval(timer); timer = null; },

    // Resolves { id, conn } of a live container that now belongs to the caller.
    async take() {
      while (idle.length) {
        const e = idle.shift();
        out++; // counted as taken while we ask, so refill doesn't start one past maxContainers
        refill();
        // the last tick may be 5s old: ask once more right before handing it to a customer
        if (await ping(e)) { e.conn.poolEntry = null; return e; }
        out--;
        retire(e, 'no-claim-reply');
      }
      // shortcut: a waiter whose share was stopped still gets the next container (the caller removes it); fine at demo scale
      return new Promise(resolve => { waiters.push(resolve); refill(); });
    },

    onMessage(conn, msg) {
      if (msg.type === 'pool-ready') {
        const s = starting.get(msg.token);
        if (!s?.id || conn.poolEntry) return conn.close();
        starting.delete(msg.token);
        // jitter so containers started together don't all expire in the same tick
        const e = { id: s.id, conn, since: Date.now(), maxAge: maxAgeMs * (0.85 + random() * 0.3), missed: 0, pong: null };
        const waiter = waiters.shift();
        if (waiter) { out++; return waiter(e); }
        conn.poolEntry = e;
        idle.push(e);
        return;
      }
      const e = conn.poolEntry;
      if (!e) return conn.close();
      if (msg.type === 'health-ok') { e.missed = 0; e.pong?.(true); }
    },

    // a taken container was removed (rooms.js): room for a new one under maxContainers
    release() { out = Math.max(0, out - 1); refill(); },

    onClose(conn) {
      if (conn.poolEntry) retire(conn.poolEntry, 'disconnected');
    },
  };
}
