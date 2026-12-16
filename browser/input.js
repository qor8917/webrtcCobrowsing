// Client input (normalized 0–1 coordinates) → CDP Input events on the active tab.
// KEY_DEFS: KeyboardEvent.code/key -> Windows virtual key code (the same table Puppeteer's keyboard uses)
import { _keyDefinitions as KEY_DEFS } from 'puppeteer-core/internal/common/USKeyboardLayout.js';
const PHASE = { start: 'touchStart', move: 'touchMove', end: 'touchEnd', cancel: 'touchCancel' };
const MOUSE = { down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' };
const NO_TEXT = 1 | 2 | 4; // Alt, Ctrl, Meta held: a shortcut (Ctrl+A selects all), not typing

// Touches cross Wi-Fi and often arrive in bursts. Chrome derives fling speed from event timing, so a slow drag
// delivered in a burst looks like a fast swipe and the page jumps. Replay each gesture at the sender's own
// spacing (msg.t, ms on its clock): a small jitter buffer anchored at the gesture's first event.
const MAX_WAIT_MS = 100; // longer gaps are real pauses (or a stalled network): re-anchor instead of stalling
let anchor = null, touchChain = Promise.resolve();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function paceTouch(msg) {
  if (typeof msg.t !== 'number') return undefined;
  const now = Date.now();
  if (msg.phase === 'start' && msg.points.length <= 1 || !anchor) anchor = now - msg.t;
  let due = anchor + msg.t;
  if (due - now > MAX_WAIT_MS) { anchor = now - msg.t; due = now; }
  if (due > now) await sleep(due - now);
  return Math.min(due, Date.now()) / 1000;
}

export async function handleInput(cdp, msg, { width, height }) {
  if (msg.type === 'touch') {
    // pacing is serialized so a paced event isn't overtaken; the send is not awaited in the chain:
    // Chrome acks a touch only after its next frame (~17ms), so waiting for acks queues up a whole drag
    const paced = touchChain.then(() => paceTouch(msg));
    touchChain = paced.catch(() => {});
    const timestamp = await paced;
    // for "end" the points are the fingers still down, as in TouchEvent.touches
    return cdp.send('Input.dispatchTouchEvent', {
      type: PHASE[msg.phase], ...(timestamp && { timestamp }),
      touchPoints: msg.points.map(p => ({ x: p.x * width, y: p.y * height, id: p.id })),
    });
  }
  if (msg.type === 'mouse') {
    // a PC mouse stays a mouse (a left-button drag selects text); the page still sees a touch-capable phone
    const pressed = msg.phase !== 'up';
    return cdp.send('Input.dispatchMouseEvent', {
      type: MOUSE[msg.phase], x: msg.x * width, y: msg.y * height, button: 'left', buttons: pressed ? 1 : 0, clickCount: msg.clicks ?? 1,
      modifiers: msg.mods ?? 0,
    });
  }
  if (msg.type === 'wheel') {
    return cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: msg.x * width, y: msg.y * height, deltaX: 0, deltaY: msg.dy, modifiers: msg.mods ?? 0 });
  }
  if (msg.type === 'text') {
    const expr = `window.__cbSetValue && window.__cbSetValue(${JSON.stringify(msg.value)}, ${msg.selStart}, ${msg.selEnd})`;
    return cdp.send('Runtime.evaluate', { expression: expr });
  }
  if (msg.type === 'key') {
    const d = KEY_DEFS[msg.code] ?? KEY_DEFS[msg.key];
    if (!d) return; // e.g. 'Unidentified'; IME text arrives as 'text' instead
    const mods = msg.mods ?? 0;
    const text = mods & NO_TEXT ? undefined : d.text ?? (msg.key.length === 1 ? msg.key : undefined);
    const base = { key: msg.key, code: d.code ?? msg.code, windowsVirtualKeyCode: d.keyCode, nativeVirtualKeyCode: d.keyCode, modifiers: mods, location: d.location ?? 0 };
    const down = () => cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text && { text, unmodifiedText: text }) });
    const up = () => cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    if (msg.phase === 'down') return down();
    if (msg.phase === 'up') return up();
    await down();
    return up();
  }
}
