// Client input (server/protocol.js: touch, mouse, wheel, key; 0-1 coordinates) -> scrcpy control messages.
import { msg, ACTION } from './scrcpy.js';

// The emulator screen for a customer of w x h CSS px: s x that size with density 160 * s, so Android's dp size
// equals the customer's CSS size. 1x like the chrome share, never past the AVD's 720x1600 panel (Dockerfile):
// the emulator renders the whole panel in software, so a bigger one costs CPU on every frame. Multiples of 8 for the encoder.
export function screenSize(w, h) {
  const s = Math.min(1, 720 / Math.min(w, h), 1600 / Math.max(w, h));
  const r8 = v => Math.max(8, Math.round(v * s / 8) * 8);
  return { width: r8(w), height: r8(h), density: Math.round(160 * s) };
}

const at = (p, { width, height }) => ({
  x: Math.min(width - 1, Math.round(p.x * width)), y: Math.min(height - 1, Math.round(p.y * height)), w: width, h: height,
});

// `points` are the sender's fingers still down after this event (as TouchEvent.touches). Each sender's fingers
// are kept apart (agent ids + 10), so one person lifting doesn't lift the other's fingers.
export function createTouches(send) {
  const down = new Map(); // pointerId -> last point
  return (m, size) => {
    const base = m.from === 'agent' ? 10 : 0;
    const now = new Map(m.phase === 'cancel' ? [] : m.points.map(p => [p.id + base, p]));
    for (const [id, p] of down) {
      if (id < base || id >= base + 10 || now.has(id)) continue;
      send(msg.touch({ action: ACTION.UP, pointerId: id, ...at(p, size), pressure: 0 }));
      down.delete(id);
    }
    for (const [id, p] of now) {
      send(msg.touch({ action: down.has(id) ? ACTION.MOVE : ACTION.DOWN, pointerId: id, ...at(p, size), pressure: 1 }));
      down.set(id, p);
    }
  };
}

// A PC mouse is one finger: on Android a drag should scroll a list, as a finger does
const MOUSE_PHASE = { down: 'start', move: 'move', up: 'end' };
export const mouseToTouch = m => ({ type: 'touch', phase: MOUSE_PHASE[m.phase], points: m.phase === 'up' ? [] : [{ x: m.x, y: m.y, id: 0 }], from: m.from });

// android.view.KeyEvent keycodes
const KEYCODES = { Enter: 66, Backspace: 67, Delete: 112, Tab: 61, Escape: 111, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21,
  ArrowRight: 22, Home: 122, End: 123, PageUp: 92, PageDown: 93 };
// client mod bits (Alt 1, Ctrl 2, Meta 4, Shift 8) -> KeyEvent meta state (X_ON | X_LEFT_ON)
const META = [[1, 0x12], [2, 0x3000], [4, 0x30000], [8, 0x41]];
const SHORTCUT = 1 | 2 | 4;

const held = new Map(); // physical key -> keycode sent DOWN: its UP must follow even if the modifiers changed meanwhile

export function keyMessages(m) {
  const mods = m.mods ?? 0, id = m.code ?? m.key;
  const metastate = META.reduce((s, [bit, v]) => (mods & bit ? s | v : s), 0);
  if (m.phase === 'up' && held.has(id)) {
    const keycode = held.get(id);
    held.delete(id);
    return [msg.key({ action: ACTION.UP, keycode, metastate })];
  }
  // a character is typed as text (no keyboard layout to match); Korean comes later (spec 9)
  if ([...m.key].length === 1 && !(mods & SHORTCUT)) return m.phase === 'up' ? [] : [msg.text(m.key)];
  let keycode = KEYCODES[m.key];
  if (keycode === undefined && /^[a-z]$/i.test(m.key)) keycode = 29 + m.key.toLowerCase().charCodeAt(0) - 97; // KEYCODE_A..Z
  if (keycode === undefined || m.phase === 'up') return []; // an up whose down never went out as a keycode
  if (m.phase === 'down') { held.set(id, keycode); return [msg.key({ action: ACTION.DOWN, keycode, metastate })]; }
  return [ACTION.DOWN, ACTION.UP].map(action => msg.key({ action, keycode, metastate }));
}

// Keyboard output, in order: keys as they come, committed IME text (web/input.js `compose`, Korean) by paste: no key map
// types Hangul. The syllable still being composed shows only on the sender's page (replacing it here with Backspace +
// paste came out wrong: the app pastes on its own time, so a Backspace sent after a paste could land before it).
// So nothing goes out until `gapMs` after a paste, and commits that come meanwhile go in one paste. Measured on an
// idle emulator: pastes 60ms apart pasted the wrong text, 120ms apart were right.
// shortcut: a fixed wait, not a real "pasted" signal; a much heavier load could still reorder.
export function createTyper(send, gapMs = 250) {
  let lastPaste = -Infinity, pending = null, chain = Promise.resolve();
  const settle = async () => { const wait = lastPaste + gapMs - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); };
  return {
    compose({ text, end }) {
      if (!end || !text) return;
      if (pending) { pending.text += text; return; }
      const p = pending = { text };
      chain = chain.then(async () => {
        await settle();
        if (pending === p) pending = null; // commits that came during the wait are in p
        send(msg.setClipboard(p.text, true));
        lastPaste = Date.now();
      });
    },
    // a key closes the pending paste: text committed after it must not go before it
    key(bufs) { pending = null; chain = chain.then(async () => { await settle(); bufs.forEach(send); }); },
    idle: () => chain,
  };
}

// one wheel notch (~100px in browsers) = one Android scroll step; positive vscroll scrolls up
export const wheelMessage = (m, size) => msg.scroll({ ...at(m, size), hscroll: 0, vscroll: Math.max(-1, Math.min(1, -m.dy / 100)) });

// Copied from browser/input.js (the containers share no files): replay a gesture at the sender's own spacing
// (msg.t), so a slow drag that arrives in a Wi-Fi burst doesn't look like a fling.
const MAX_WAIT_MS = 100;
let anchor = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function paceTouch(m) {
  if (typeof m.t !== 'number') return;
  const now = Date.now();
  if (m.phase === 'start' && m.points.length <= 1 || !anchor) anchor = now - m.t;
  let due = anchor + m.t;
  if (due - now > MAX_WAIT_MS) { anchor = now - m.t; due = now; }
  if (due > now) await sleep(due - now);
}
