// The moment a finger lifts, Chrome works out how fast it was going from when the touches ARRIVED (it ignores the time
// a compositor puts on them) and lets the page run on at that speed. Touches held up by the network and arriving all
// together look like a very fast swipe: the page jumps ~2000px after a 200px drag. So when they arrived unevenly, the
// finger stays down a moment longer, moving on at the speed it really had. Nothing before the lift is changed or held.
export const GLIDE_MS = 100; // Chrome looks at the last 100ms
const UNEVEN_MS = 12, STOPPED_MS = 40; // a finger still for this long has stopped (Chrome's own rule)

// moves: { t: the sender's clock, at: ours, x, y }, oldest first. null: lift now, Chrome will get it right.
// Else the finger's speed, in screens per ms.
export function liftSpeed(moves, up) {
  const last = moves.at(-1), recent = moves.filter(m => up.t - m.t <= GLIDE_MS);
  if (moves.length < 3) return null;
  const late = [...recent, last, up].map(m => m.at - m.t);
  if (Math.max(...late) - Math.min(...late) <= UNEVEN_MS) return null;
  const first = recent.find(m => last.t - m.t <= 60);
  if (up.t - last.t > STOPPED_MS || !first || last.t === first.t) return { x: 0, y: 0 };
  return { x: (last.x - first.x) / (last.t - first.t), y: (last.y - first.y) / (last.t - first.t) };
}
