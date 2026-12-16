// Pure helpers shared by the client pages (unit-tested with node:test).
export const TOOLBAR_H = 88; // tab row 40 + url row 48

// The customer's browser identity too: the shared Chrome takes their UA, platform, languages, time zone and,
// for a Chromium customer, their client hints (uaData), so sites see one consistent browser (browser/tabs.js).
// toolbarH: what the tab/URL bars take from the height; an android share has none (it shows its own system bars)
export function deviceInfo(win, uaData, toolbarH = TOOLBAR_H) {
  const n = win.navigator;
  let tz;
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
  return { w: win.innerWidth, h: win.innerHeight - toolbarH, dpr: win.devicePixelRatio, ua: n.userAgent,
    ...(n.platform && { platform: n.platform.slice(0, 64) }),
    ...(n.languages?.length && { langs: n.languages.slice(0, 10) }),
    ...(tz && { tz }),
    ...(uaData && { uaData }) };
}

// navigator.userAgentData high-entropy values -> CDP UserAgentMetadata (only the fields server/protocol.js allows)
export const UA_HINTS = ['architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'wow64'];
export const uaMeta = v => v && {
  brands: v.brands, ...(v.fullVersionList && { fullVersionList: v.fullVersionList }), mobile: !!v.mobile, wow64: !!v.wow64,
  platform: v.platform ?? '', platformVersion: v.platformVersion ?? '', architecture: v.architecture ?? '', model: v.model ?? '', bitness: v.bitness ?? '',
};

const clamp01 = v => Math.min(1, Math.max(0, v));
// Touch.identifier -> CDP touch id 0-9 (protocol.js). Safari's identifiers can be negative, and JS % keeps the sign
export const touchId = identifier => ((identifier % 10) + 10) % 10;

export function normalizePoint(clientX, clientY, rect) {
  return { x: clamp01((clientX - rect.left) / rect.width), y: clamp01((clientY - rect.top) / rect.height) };
}

export function hitEditable(items, x, y) {
  return items.find(i => x >= i.x && x <= i.x + i.w && y >= i.y && y <= i.y + i.h) ?? null;
}

// The soft keyboard only shrinks the height; only a width change (rotation) resizes the remote browser.
export function shouldResendDevice(prev, next) {
  return prev == null || prev.w !== next.w;
}

// Mirror the remote field's value into the local hidden input unless this user is mid-typing
// (an IME composition, or a keystroke in the last 500ms whose echo may still be in flight).
export function shouldApplyRemoteValue({ composing, lastLocalInput, now, remote, local, inputType }) {
  return !composing && remote !== undefined && inputType !== 'password' && remote !== local && now - lastLocalInput >= 500;
}

// What a focus message does to the local keyboard. A desktop can focus programmatically; a phone needs a tap.
export function keyboardAction({ role, hiddenFocused, valueOnly }) {
  if (hiddenFocused) return 'sync';
  if (valueOnly) return 'none';
  return role === 'agent' ? 'open' : 'button';
}

// Android's back / hide-keyboard closes the keyboard without blurring the field: spot it as the visual viewport
// growing back by roughly a keyboard height (the URL bar or suggestion strip changes it far less)
export const keyboardClosed = (prevH, h) => h - prevH > 120;

// A PC mouse stays a mouse on either side (a left-button drag selects text; the wheel scrolls). The agent's other
// pointers (touchscreen, pen) act as one finger. A phone's fingers already come in as touch events: null, not twice.
export const pointerPath = (role, pointerType) => (pointerType === 'mouse' ? 'mouse' : role === 'agent' ? 'finger' : null);

// same rule as server/protocol.js join; the server silently drops a join that fails it
export const isRoomId = r => /^[A-Za-z0-9-]{1,64}$/.test(r ?? '');

// CDP modifier bits (Alt 1, Ctrl 2, Meta 4, Shift 8) of a keyboard/mouse/wheel event
export const keyMods = e => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

// Page keys go to the shared browser unless the local page itself has focus somewhere that takes keys
// (the hidden typing input, the address bar, a button)
export const ownsKeys = el => !!el?.closest?.('input, textarea, select, button, [contenteditable]:not([contenteditable="false"])');
