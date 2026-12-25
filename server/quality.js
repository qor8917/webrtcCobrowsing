// How much picture a viewer's line gets, decided from what their page measures once a second (web/net.js).
// Nothing on the way from Janus to a viewer slows down by itself: sent too much, sound breaks up with the picture.
// kbps; screen: the shared browser's encoder, face: the other side's camera. What is left is for sound.
export const STEPS = [
  { screen: 1500, face: 1000 },
  { screen: 900, face: 500 },
  { screen: 500, face: 250 },
  { screen: 300, face: 150 },
  { screen: 200, face: 150, faceOff: true }, // during a share the face gives way to the screen (300 still filled a 0.6Mbps line)
];
const LAST = STEPS.length - 1;

// Quick down, slow up: every step up is a try that may break the sound again.
const LOSS = 5, DELAY = 150;             // bad: percent lost, ms slower than the line's best
const AWFUL_LOSS = 20, AWFUL_DELAY = 400; // two steps at once
const HALF_LOSS = 40;                    // three: the line is far too narrow, and the sound is breaking up right now
const SETTLE_MS = 2000;                  // what was already on its way when a step was taken
const UP_MS = 10_000, UP_MAX_MS = 60_000, HELD_MS = 30_000;

export function createQuality({ now = Date.now } = {}) {
  let level = 0, bad = 0, downAt = -Infinity, upAt = -Infinity, calmSince = now(), wait = UP_MS;
  return {
    get level() { return level; },
    // delay: only there when it was measured anew
    report({ loss, delay }) {
      const t = now();
      const isBad = loss >= LOSS || delay >= DELAY, awful = loss >= AWFUL_LOSS || delay >= AWFUL_DELAY;
      if (isBad) {
        calmSince = t;
        if (t - downAt < SETTLE_MS) return;
        if (++bad < 2 && !awful) return;
        bad = 0;
        if (level === LAST) return;
        if (t - upAt > HELD_MS) wait = UP_MS;
        else wait = Math.min(wait * 2, UP_MAX_MS); // the last step up was one too many
        level = Math.min(LAST, level + (loss >= HALF_LOSS ? 3 : awful ? 2 : 1));
        downAt = t;
        upAt = -Infinity;
        return;
      }
      if (delay !== undefined) bad = 0;
      else if (loss === 0 && bad) return; // no news about the delay
      if (level > 0 && t - calmSince >= wait) { level--; upAt = calmSince = t; }
    },
  };
}
