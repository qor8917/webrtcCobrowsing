// Android: a sound is heard by the call's volume only if the microphone was on when its output was made. Otherwise it goes by
// the media volume for good, and the buttons at the side, which then change the call's, do nothing. Chromium decides it so
// (AudioManagerAndroid::MakeLowLatencyOutputStream), and keeps an output that fell silent for five seconds. So everything
// that can be heard in a call starts here: after the microphone, and never without it while one can still come.
const WAIT_MS = 60_000, REST_MS = 5500;
export function createGate({ ua = globalThis.navigator?.userAgent ?? '' } = {}) {
  const android = /Android/.test(ua), all = new Set();
  let mic = 'coming', resting = false, late = false, timer;
  const begin = p => { p.on = true; p.wrong = android && mic !== 'on'; p.start(); };
  const hush = p => { p.on = false; p.stop(); };
  const settle = () => {
    if (resting || (android && mic === 'coming' && !late)) return;
    for (const p of all) if (!p.on) begin(p);
  };
  // all of them at once: an output that one of them still uses would stay
  const rest = () => {
    if (resting || !android) return;
    resting = true;
    for (const p of all) if (p.on) hush(p);
    setTimeout(() => { resting = false; settle(); }, REST_MS);
  };
  const wait = () => {
    clearTimeout(timer);
    timer = undefined;
    late = false;
    if (android && mic === 'coming') timer = setTimeout(() => { late = true; settle(); }, WAIT_MS);
  };
  return {
    // start(), and stop() to be silent for a while; end() when it is over
    play(start, stop) {
      const p = { start, stop, on: false, wrong: false };
      all.add(p);
      if (mic === 'coming' && !timer) wait();
      settle();
      return { end() { all.delete(p); } };
    },
    // 'on', 'coming' (asked for, or being opened again), or 'none': refused, or something else has it
    mic(state) {
      if (!android || state === mic) return;
      mic = state;
      wait();
      if (mic === 'coming') for (const p of all) if (p.on && !p.wrong) hush(p);
      if (mic === 'on' && [...all].some(p => p.on && p.wrong)) rest();
      settle();
    },
    get heard() { return [...all].some(p => p.on); },
    again: rest,
  };
}
