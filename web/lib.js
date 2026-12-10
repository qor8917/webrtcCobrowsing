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
