// By which of Android's volumes the other side is heard, in our app only (app/lib/sound.dart, version 5 on): no page can see
// that. It has to be the call's. Chromium decides when it makes a sound output, and keeps one that fell silent for five
// seconds; so nothing is heard before the phone is in its call mode (ready), and a voice that goes by the media volume all the
// same is started again, once, after a longer silence (gone: until that output is really closed). onQuiet: that did not help
// either, and the buttons at the side change a volume that is not heard.
const LOOK_MS = 3000, POLL_MS = 100, READY_MAX = 2000, GONE_MAX = 2500;
export function startSound({ send, call, onQuiet = () => {}, bridge = globalThis.CobrowseApp, win = globalThis.window, doc = globalThis.document }) {
  const others = win.cobrowseApp, look = () => bridge.postMessage(JSON.stringify({ type: 'sound-look' }));
  const waiting = new Set();
  let told = '', wrong = 0, waited = null, repair = null, noted = false;
  const tell = m => {
    const now = { type: 'sound', mode: m.mode, uses: m.uses, aec: m.aec, ...(waited !== null && { waited }), ...(repair && { repair }) }, s = JSON.stringify(now);
    if (s !== told) { told = s; send(now); }
  };
  // asks until the app's answer is good, for max ms; resolves to how long it took
  const until = (good, max) => new Promise(done => {
    const from = Date.now(), w = { good, ok: false };
    waiting.add(w);
    look();
    const timer = setInterval(() => {
      const ms = Date.now() - from;
      if (ms < max && !w.ok) return look();
      clearInterval(timer);
      waiting.delete(w);
      done(ms);
    }, POLL_MS);
  });
  win.cobrowseApp = m => {
    if (m.type !== 'sound') return others?.(m);
    for (const w of waiting) w.ok = w.good(m);
    if (!call()?.voice || repair === 'begins') return;
    tell(m);
    wrong = m.mode === 'call' && m.uses.includes('media') && !m.uses.includes('voice') ? wrong + 1 : 0;
    if (wrong < 2) return;
    if (repair) { if (!noted) onQuiet(); noted = true; return; }
    repair = 'begins'; wrong = 0;
    tell(m);
    Promise.resolve(call().restartVoice()).then(() => { repair = 'done'; });
  };
  setInterval(() => { if (call()?.voice && !doc.hidden) look(); }, LOOK_MS);
  return {
    ready: () => until(m => m.mode === 'call', READY_MAX).then(ms => { waited = ms; }),
    gone: () => until(m => !m.uses.includes('media'), GONE_MAX),
  };
}
