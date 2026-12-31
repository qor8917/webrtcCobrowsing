// Android: a sound is heard by the call's volume only if the microphone was on when its output was made. Otherwise it goes by
// the media volume for good, and the buttons at the side, which then change the call's, do nothing. Chromium decides it so
// (AudioManagerAndroid::MakeLowLatencyOutputStream), and keeps an output that fell silent for five seconds. So everything
// that can be heard in a call starts here: after our own microphone, or a silent stand-in when there is none (call.js). The stand-in does not make a call for Android: the
// media volume is right then, and once the real one comes everything is started again.
// The phone may take longer to get into its call mode than the microphone to be on. ready() resolves once it is there and
// gone() once no media output is left (app-sound.js, in our app only: no page can see either).
const REST_MS = 5500;
export function createGate({ ua = globalThis.navigator?.userAgent ?? '', ready = null, gone = null } = {}) {
  const android = /Android/.test(ua), all = new Set();
  let mic = 'coming', resting = false, calling = false, turn = 0;
  const hush = (which = () => true) => { for (const p of all) if (p.on && which(p)) { p.on = false; p.stop(); } };
  const settle = () => {
    if (resting || (android && !(mic === 'on' ? calling : mic === 'stand-in'))) return;
    for (const p of all) if (!p.on) { p.on = true; p.wrong = android && mic !== 'on'; p.start(); }
  };
  // all of them at once: an output that one of them still uses would stay
  const rest = () => new Promise(done => {
    if (resting || !android) return done();
    resting = true;
    hush();
    const back = () => { resting = false; settle(); done(); };
    setTimeout(() => (gone ? gone().then(back) : back()), REST_MS);
  });
  return {
    // start(), and stop() to be silent for a while; end() when it is over
    play(start, stop) {
      const p = { start, stop, on: false, wrong: false };
      all.add(p);
      settle();
      return { end() { all.delete(p); } };
    },
    // 'on', 'coming' (asked for, or being opened again), or 'stand-in': refused, not answered, or something else has it
    mic(state) {
      if (!android || state === mic) return;
      mic = state;
      const me = ++turn;
      calling = mic === 'on' && !ready;
      if (mic === 'coming') hush(p => !p.wrong);
      if (mic === 'on' && [...all].some(p => p.on && p.wrong)) rest();
      if (mic === 'on' && ready) ready().then(() => { if (me === turn) { calling = true; settle(); } });
      settle();
    },
    get heard() { return [...all].some(p => p.on); },
    again: rest,
  };
}
