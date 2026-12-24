// Client input (normalized 0–1 coordinates) → the shared screen. Mouse, touch and wheel go in as real input
// (compositor.js), so everything in the picture reacts: the page, Chrome's tabs, menus, alerts, lists.
// The keyboard has two ways in: while a page has it, through CDP (any character, Korean included, straight into the field);
// while Chrome's own UI has it (address bar, an alert), as real keys, and text by paste: no key map types Hangul.
// KEY_DEFS: KeyboardEvent.code/key -> Windows virtual key code (the same table Puppeteer's keyboard uses)
import { touchPacer, createGlide } from './pace.js';
import { _keyDefinitions as KEY_DEFS } from 'puppeteer-core/internal/common/USKeyboardLayout.js';
const NO_TEXT = 1 | 2 | 4; // Alt, Ctrl, Meta held: a shortcut (Ctrl+A selects all), not typing

// KeyboardEvent.code -> evdev key code. Left out on purpose: F11/F12 (hide the bars, developer tools), lone modifiers.
const EVDEV = { Escape: 1, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, BracketLeft: 26, BracketRight: 27, Enter: 28, NumpadEnter: 28,
  Semicolon: 39, Quote: 40, Backquote: 41, Backslash: 43, Comma: 51, Period: 52, NumpadDecimal: 52, Slash: 53, NumpadDivide: 53, Space: 57,
  Home: 102, ArrowUp: 103, PageUp: 104, ArrowLeft: 105, ArrowRight: 106, End: 107, ArrowDown: 108, PageDown: 109, Delete: 111 };
[...'1234567890'].forEach((c, i) => { EVDEV['Digit' + c] = EVDEV['Numpad' + c] = 2 + i; });
for (const [row, first] of [['QWERTYUIOP', 16], ['ASDFGHJKL', 30], ['ZXCVBNM', 44]]) [...row].forEach((c, i) => { EVDEV['Key' + c] = first + i; });
for (let i = 1; i <= 10; i++) EVDEV['F' + i] = 58 + i;
const CTRL = 29;
// client modifier bits: Alt 1, Ctrl 2, Meta 4 (a Mac's Cmd: Ctrl here), Shift 8
const modKeys = (mods = 0) => [mods & 1 && 56, mods & (2 | 4) && CTRL, mods & 8 && 42].filter(Boolean);
const down = codes => codes.map(c => [c, true]);
const up = codes => [...codes].reverse().map(c => [c, false]);
const press = codes => [...down(codes), ...up(codes)];

let touchChain = Promise.resolve();
const touchDue = touchPacer();
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function paceTouch(msg) {
  const now = Date.now(), wait = touchDue(msg, now) - now;
  if (wait > 0) await sleep(wait);
}

// Our touch messages list the fingers on the glass; a real screen wants what changed.
let fingers = new Set();
function touchOps({ phase, points }) {
  if (phase === 'cancel') { fingers.clear(); return [['cancel']]; }
  const now = new Set(points.map(p => p.id));
  const ops = [...fingers].filter(id => !now.has(id)).map(id => ['up', id]);
  for (const p of points) {
    if (!fingers.has(p.id)) ops.push(['down', p.id, p.x, p.y]);
    else if (phase === 'move') ops.push(['move', p.id, p.x, p.y]);
  }
  fingers = now;
  return ops;
}

// A one-finger drag on an uneven network is played by a glide (pace.js). It is one link of touchChain, from the drag's
// first move to its end; the drag's events go to it as they come.
const UNEVEN_MS = 8, TICK_MS = 1000 / 60;
let started = null, glide = null; // the drag's first touch; the glide taking events now
function toGlide(screen, msg) {
  const now = Date.now(), p = msg.points[0], one = msg.phase === 'move' && msg.points.length === 1 && typeof msg.t === 'number';
  if (glide) {
    const g = glide;
    if (msg.from === g.from && (one && p.id === g.id || msg.phase === 'end' && !msg.points.length && typeof msg.t === 'number')) {
      touchDue.note(g.from, now - g.anchor - msg.t);
      if (one) g.path.push({ x: p.x, y: p.y, t: msg.t });
      else { g.path.end(msg.t); g.ended = true; glide = null; }
      return g.played;
    }
    g.cut = true; // a second finger, or the other person
    glide = null;
  }
  if (msg.phase === 'start') started = msg.points.length === 1 && typeof msg.t === 'number' ? { ...p, t: msg.t, from: msg.from, anchor: now - msg.t } : null;
  else if (started && one && p.id === started.id && msg.from === started.from && touchDue.lateness(msg.from) >= UNEVEN_MS) {
    const { id, from, anchor } = started;
    const g = glide = { id, from, anchor, path: createGlide(started, anchor) };
    g.path.push({ x: p.x, y: p.y, t: msg.t });
    g.played = touchChain.then(() => playGlide(screen, g));
    touchChain = g.played.catch(() => {});
    started = null;
    return g.played;
  } else started = null; // played event by event, all of it
  return null;
}
async function playGlide(screen, g) {
  let at = {}, tick = performance.now();
  for (;;) {
    const { x, y, done } = g.path.at(Date.now(), { slack: touchDue.slack(g.from), ahead: touchDue.lateness(g.from) });
    if (x !== at.x || y !== at.y) screen.touch(touchOps({ phase: 'move', points: [{ id: g.id, x, y }] }));
    at = { x, y };
    if (done || g.cut) break;
    tick = Math.max(tick + TICK_MS, performance.now()); // by the clock: sleeping TICK_MS each time would fall short of 60 a second
    await sleep(tick - performance.now());
  }
  if (g.ended) screen.touch(touchOps({ phase: 'end', points: [] }));
}

let heldMods = [];
function mouse(screen, msg, x, y) {
  if (msg.phase === 'down') { heldMods = modKeys(msg.mods); if (heldMods.length) screen.keys(down(heldMods)); }
  screen.mouse(msg.phase, x, y);
  if (msg.phase === 'up' && heldMods.length) { screen.keys(up(heldMods)); heldMods = []; }
}

// not awaited: a key that opens an alert is only answered once the alert is closed
const toPage = (cdp, method, params) => { cdp.send(method, params).catch(e => console.error(method, e.message)); };
function pageKey(cdp, msg) {
  const d = KEY_DEFS[msg.code] ?? KEY_DEFS[msg.key];
  if (!d) return; // e.g. 'Unidentified'; IME text arrives as 'text' instead
  const mods = msg.mods ?? 0;
  const text = mods & NO_TEXT ? undefined : d.text ?? (msg.key.length === 1 ? msg.key : undefined);
  const base = { key: msg.key, code: d.code ?? msg.code, windowsVirtualKeyCode: d.keyCode, nativeVirtualKeyCode: d.keyCode, modifiers: mods, location: d.location ?? 0 };
  if (msg.phase !== 'up') toPage(cdp, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text && { text, unmodifiedText: text }) });
  if (msg.phase !== 'down') toPage(cdp, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

// pressed and released at once: an up lost on the way would leave the key repeating (the sender repeats a held one)
function realKey(screen, msg) {
  const code = EVDEV[msg.code || KEY_DEFS[msg.key]?.code];
  if (code && msg.phase !== 'up') screen.keys(press([...modKeys(msg.mods), code]));
}

let typed = ''; // what the client's typing field holds, as last put into Chrome's own field
async function realText(tabs, screen, { value }) {
  if (value === typed) return; // only the selection changed
  typed = value;
  if (value) await tabs.copy(value);
  screen.keys([...press([CTRL, EVDEV.KeyA]), ...press(value ? [CTRL, EVDEV.KeyV] : [EVDEV.Backspace])]);
}

async function keyboard(tabs, screen, msg) {
  const page = await tabs.focused();
  if (msg.type === 'key') return page ? pageKey(page.cdp, msg) : realKey(screen, msg);
  if (!page) return realText(tabs, screen, msg);
  toPage(page.cdp, 'Runtime.evaluate', { expression: `window.__cbSetValue && window.__cbSetValue(${JSON.stringify(msg.value)}, ${msg.selStart}, ${msg.selEnd})` });
}

let chain = Promise.resolve(); // keys and clicks, in the order they came
const inOrder = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

export async function handleInput(tabs, screen, msg) {
  if (msg.type === 'touch') {
    // pacing is serialized so a paced event isn't overtaken
    const gliding = toGlide(screen, msg);
    if (gliding) return gliding;
    const paced = touchChain.then(() => paceTouch(msg));
    touchChain = paced.catch(() => {});
    await paced;
    if (msg.phase === 'start') typed = '';
    return screen.touch(touchOps(msg));
  }
  const x = msg.x * tabs.width, y = msg.y * tabs.height;
  if (msg.type === 'mouse') return inOrder(() => { if (msg.phase === 'down') typed = ''; mouse(screen, msg, x, y); });
  if (msg.type === 'wheel') {
    const mods = modKeys(msg.mods);
    if (mods.length) screen.keys(down(mods));
    screen.wheel(x, y, msg.dy);
    if (mods.length) screen.keys(up(mods));
    return;
  }
  return inOrder(() => keyboard(tabs, screen, msg));
}
