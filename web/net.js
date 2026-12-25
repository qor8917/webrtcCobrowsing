// How this device's line does, once a second, for the server to decide how much picture to send (server/quality.js).

// Per call: { loss, delay? } since the last one, or null when there is nothing to compare with.
// loss: percent of packets that never came. delay: ms slower than the line's best so far; a mobile line that is full
// first gets slow and only then loses. Measured by the browser's own connection checks, every few seconds.
export function createMeter() {
  let last = null, best = Infinity;
  return (pc, stats) => {
    const now = { pc, got: 0, lost: 0, rtt: 0, answers: 0 };
    for (const s of stats.values()) {
      if (s.type === 'inbound-rtp') { now.got += s.packetsReceived; now.lost += s.packetsLost; }
      if (s.type === 'candidate-pair' && s.nominated) { now.rtt = s.totalRoundTripTime; now.answers = s.responsesReceived; }
    }
    const was = last;
    last = now;
    if (was?.pc !== pc || !now.got) return null;
    const got = now.got - was.got, lost = Math.max(0, now.lost - was.lost);
    const out = { loss: got ? 100 * lost / (got + lost) : 100 };
    if (now.answers > was.answers) {
      const rtt = 1000 * (now.rtt - was.rtt) / (now.answers - was.answers);
      best = Math.min(best, rtt);
      out.delay = Math.round(rtt - best);
    }
    return out;
  };
}

// pcs(): what this device receives on, the most telling first: the shared screen comes straight from our server, while
// the other side's face may already have lost something on their line.
export function startNet({ send, pcs }) {
  const meter = createMeter();
  let measuring = false;
  const off = () => { if (measuring) send({ type: 'net', off: true }); measuring = false; };
  async function measure() {
    const pc = pcs().find(p => p && ['connected', 'disconnected'].includes(p.connectionState));
    if (!pc || document.hidden) return off(); // browsers slow down or stop pages in the background
    const m = meter(pc, await pc.getStats());
    if (!m) return;
    measuring = true;
    send({ type: 'net', ...m });
  }
  setInterval(() => measure().catch(() => {}), 1000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) off(); });
}
