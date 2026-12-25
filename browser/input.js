// Client input (normalized 0–1 coordinates) → the shared screen. Mouse, touch and wheel go in as real input
// (compositor.js), so everything in the picture reacts: the page, Chrome's tabs, menus, alerts, lists.
// The keyboard has two ways in: while a page has it, through CDP (any character, Korean included, straight into the field);
// while Chrome's own UI has it (address bar, an alert), as real keys, and text by paste: no key map types Hangul.
// KEY_DEFS: KeyboardEvent.code/key -> Windows virtual key code (the same table Puppeteer's keyboard uses)
import { _keyDefinitions as KEY_DEFS } from 'puppeteer-core/internal/common/USKeyboardLayout.js';
import { GLIDE_MS, liftSpeed } from './lift.js';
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

let moves = [], glide = null; // the drag so far (one finger); glide: a finger about to lift (lift.js)
function touch(screen, msg) {
  glide?.finish();
  const at = performance.now(), { phase, points: [p], t = at } = msg;
  const alone = msg.points.length === 1 && fingers.size <= 1;
  if (phase === 'end' && !p && fingers.size === 1) {
    const v = liftSpeed(moves, { t, at }), from = moves.at(-1), id = [...fingers][0];
    moves = [];
    if (v) {
      const timer = setInterval(() => {
        const ms = performance.now() - at, on = (a, speed) => Math.min(1, Math.max(0, a + speed * ms));
        if (ms >= GLIDE_MS) return glide.finish();
        if (v.x || v.y) screen.touch([['move', id, on(from.x, v.x), on(from.y, v.y)]]);
      }, 16);
      glide = { finish() { clearInterval(timer); glide = null; screen.touch(touchOps(msg)); } };
      return;
    }
  }
  if (phase === 'start') moves = [];
  if (!alone) moves = []; // two fingers: a pinch, which has no speed to keep
  else moves = [...moves.slice(-30), { t, at, x: p.x, y: p.y }];
  screen.touch(touchOps(msg));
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
  if (msg.type === 'private') return page && toPage(page.cdp, 'Runtime.evaluate', { expression: `window.__cbPrivate && window.__cbPrivate(${msg.on === true})` });
  // a private field is the customer's alone (alone: there is no customer who could open it)
  if (page && msg.from === 'agent' && !msg.alone && await page.page.evaluate('Boolean(window.__cbClosed && window.__cbClosed())').catch(() => true)) return;
  if (msg.type === 'key') return page ? pageKey(page.cdp, msg) : realKey(screen, msg);
  if (!page) return realText(tabs, screen, msg);
  toPage(page.cdp, 'Runtime.evaluate', { expression: `window.__cbSetValue && window.__cbSetValue(${JSON.stringify(msg.value)}, ${msg.selStart}, ${msg.selEnd})` });
}

let chain = Promise.resolve(); // keys and clicks, in the order they came
const inOrder = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

export async function handleInput(tabs, screen, msg) {
  if (msg.type === 'touch') {
    // as it comes: no waiting, no smoothing; only the lift may need help (lift.js)
    if (msg.phase === 'start') typed = '';
    return touch(screen, msg);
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
