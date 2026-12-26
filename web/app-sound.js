// By which of Android's volumes the other side is heard, in our app only (app/lib/sound.dart, version 5 on): no page can see
// that. It has to be the call's. Chromium decides when it makes a sound output, and keeps one that fell silent for five
// seconds; so a voice that goes by the media volume during a call is started again after a longer silence.
const LOOK_MS = 3000, AGAIN_MS = 8000, TRIES = 2;
export function startSound({ send, call, bridge = globalThis.CobrowseApp, win = globalThis.window, doc = globalThis.document }) {
  const others = win.cobrowseApp;
  let told = '', wrong = 0, tries = 0, waiting = false;
  win.cobrowseApp = m => {
    if (m.type !== 'sound') return others?.(m);
    const now = { type: 'sound', mode: m.mode, uses: m.uses, aec: m.aec }, s = JSON.stringify(now);
    if (s !== told) { told = s; send(now); }
    if (m.uses.includes('voice')) tries = 0;
    if (waiting) return;
    wrong = m.mode === 'call' && m.uses.includes('media') && !m.uses.includes('voice') ? wrong + 1 : 0;
    if (wrong < 2 || tries >= TRIES) return;
    tries++; wrong = 0; waiting = true;
    setTimeout(() => { waiting = false; }, AGAIN_MS);
    call()?.restartVoice();
  };
  setInterval(() => { if (call()?.voice && !doc.hidden) bridge.postMessage(JSON.stringify({ type: 'sound-look' })); }, LOOK_MS);
}
