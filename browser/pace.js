// When to put each touch into Chrome. Touches cross Wi-Fi and phone networks and arrive unevenly: in bursts, or late.
// Chrome derives fling speed from event timing, so a slow drag delivered in a burst looks like a fast swipe and the
// page jumps. So each gesture is replayed at the sender's own spacing (msg.t, ms on its clock), from its first event on.
// An event later than its time shows as a stop and a jump. So once some have been late, drags run a little behind the
// finger: as much as was needed, SLACK_MAX_MS at most (more is smoother but slower to react; taps never wait for it).
// And on an uneven network a drag is played by a glide (below) instead of event by event.
const MAX_WAIT_MS = 100; // longer gaps are real pauses (or a stalled network): re-anchor instead of stalling
const SLACK_MAX_MS = 15; // 0 turns the slack off
const AHEAD_MAX_MS = 50; // the longest a glide goes on without news; 0 turns glides off
const FADE_MS = 0.04; // per event: how fast lateness is forgotten, from the most in about 20s of dragging

// returns due(msg, now): when to play msg, in the clock of `now`
export function touchPacer() {
  let anchor = null, dragging = false;
  const worst = new Map(); // by sender, each has its own network: how late a drag's events have been lately
  const note = (from, late) => worst.set(from, Math.max(Math.min(late, AHEAD_MAX_MS), (worst.get(from) ?? 0) - FADE_MS, 0));
  const due = (msg, now) => {
    if (typeof msg.t !== 'number') return now;
    if (msg.phase === 'start' && msg.points.length <= 1 || anchor === null) { anchor = now - msg.t; dragging = false; }
    if (msg.phase === 'move') dragging = true;
    if (dragging) note(msg.from, now - anchor - msg.t);
    const wait = dragging ? due.slack(msg.from) : 0;
    const at = anchor + msg.t + wait;
    if (at - now > MAX_WAIT_MS + wait) { anchor = now - msg.t; return now; }
    return Math.max(at, now);
  };
  due.note = note; // for a glide's events
  due.lateness = from => worst.get(from) ?? 0;
  due.slack = from => Math.min(SLACK_MAX_MS, due.lateness(from));
  return due;
}

// One finger's drag, played on the screen's clock: at(now) is where the finger was `slack` ms ago. While its
// events are later than that it goes on at the last speed for up to `ahead` ms, and eases back once the events are there.
// anchor: sender's clock -> ours, from the drag's first touch.
export function createGlide(first, anchor) {
  const seen = [first]; // {x, y, t}
  let pos = { x: first.x, y: first.y }, endT = null;
  const clamp = v => Math.min(1, Math.max(0, v));
  return {
    push(p) { seen.push(p); },
    end(t) { endT = t; },
    at(now, { slack, ahead }) {
      const h = now - anchor - slack, last = seen.at(-1);
      if (endT !== null && h >= last.t) {
        // rested before lifting: exactly there. Still moving: let go where it is, a step back would stop the page coasting
        if (endT - last.t > 60) pos = { x: last.x, y: last.y };
        return { ...pos, done: h >= endT };
      }
      const want = {};
      for (const k of ['x', 'y']) {
        if (h >= last.t) {
          const from = seen.findLast(p => last.t - p.t >= 30) ?? seen[0];
          const speed = last.t > from.t ? (last[k] - from[k]) / (last.t - from.t) : 0;
          want[k] = last[k] + speed * Math.min(h - last.t, ahead);
        } else {
          const i = seen.findIndex(p => p.t > h), a = seen[Math.max(0, i - 1)], b = seen[i];
          want[k] = b.t > a.t ? a[k] + (b[k] - a[k]) * clamp((h - a.t) / (b.t - a.t)) : b[k];
        }
        pos[k] = clamp(pos[k] + (want[k] - pos[k]) * 0.8);
      }
      return { ...pos, done: false };
    },
  };
}
