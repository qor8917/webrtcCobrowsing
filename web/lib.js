// Pure helpers shared by the client pages (unit-tested with node:test).

// The customer's browser identity too: the shared Chrome takes their UA, platform, languages, time zone and,
// for a Chromium customer, their client hints (uaData), so sites see one consistent browser (browser/tabs.js).
// h: the height the shared screen gets, when that is not the whole window
export function deviceInfo(win, uaData, h = win.innerHeight) {
  const n = win.navigator;
  let tz;
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
  return { w: win.innerWidth, h, dpr: win.devicePixelRatio, ua: n.userAgent,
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

// Any new size resizes the remote browser, but not the soft keyboard: that only takes height, while someone types.
export function shouldResendDevice(prev, next, typing = false) {
  return prev == null || prev.w !== next.w || (prev.h !== next.h && !(typing && next.h < prev.h));
}

// Mirror the remote field's value into the local hidden input unless this user is mid-typing
// (an IME composition, or a keystroke in the last 500ms whose echo may still be in flight).
export function shouldApplyRemoteValue({ composing, lastLocalInput, now, remote, local, inputType }) {
  return !composing && remote !== undefined && inputType !== 'password' && remote !== local && now - lastLocalInput >= 500;
}

// Follow a cursor or selection made on the shared page (a tap in the text, a mouse drag), so Backspace/typing acts there.
// Only from value-only updates: the focus event itself comes before Chrome has placed the cursor and says 0.
export function shouldFollowSelection({ valueOnly, selStart, selEnd, localStart, localEnd, composing, lastLocalInput, now }) {
  return !!valueOnly && selStart !== undefined && !composing && now - lastLocalInput >= 500 && (localStart !== selStart || localEnd !== selEnd);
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

// How far (x, y) the small picture may be moved from where it starts so that it stays inside the area.
export function keepInside({ x, y }, { left, top, width, height }, area, margin = 10) {
  const clamp = (v, lo, hi) => Math.max(Math.min(v, hi), lo);
  return { x: clamp(x, margin - left, area.width - margin - width - left), y: clamp(y, margin - top, area.height - margin - height - top) };
}

// How a phone learns its own address on the internet: that is what lets it and the server's PC reach each other directly
export const RTC = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

// From some networks a first try does not get through and a later one does. What does get through mostly takes 1 or 2 seconds,
// but the browser gives up only after 15: the first tries are not waited for that long, each a little longer than the one before.
// For one connection after another; isNow: still the one in use; again: makes the next. The function that comes back is to be
// called once both sides know of each other.
const TRY_MS = [4000, 5000, 5000, 7000, 10_000];
export function createRetry() {
  let early = 0;
  return (pc, isNow, again) => {
    let retried = false;
    const retry = () => { if (!retried && isNow()) { retried = true; again(); } };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') early = 0;
      if (pc.connectionState === 'failed') setTimeout(retry, 1000);
    };
    return () => {
      const wait = TRY_MS[early];
      if (wait) setTimeout(() => { if (pc.connectionState === 'connecting' && isNow()) { early++; retry(); } }, wait);
    };
  };
}
