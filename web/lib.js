// Pure helpers shared by the client pages (unit-tested with node:test).
export const TOOLBAR_H = 88; // tab row 40 + url row 48

export function deviceInfo(win) {
  return { w: win.innerWidth, h: win.innerHeight - TOOLBAR_H, dpr: win.devicePixelRatio, ua: win.navigator.userAgent };
}

const clamp01 = v => Math.min(1, Math.max(0, v));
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
