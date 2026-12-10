// Client input (normalized 0–1 coordinates) → CDP Input events on the active tab.
const PHASE = { start: 'touchStart', move: 'touchMove', end: 'touchEnd', cancel: 'touchCancel' };
const KEYS = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
};

export async function handleInput(cdp, msg, { width, height }) {
  if (msg.type === 'touch') {
    // for "end" the points are the fingers still down, as in TouchEvent.touches
    return cdp.send('Input.dispatchTouchEvent', {
      type: PHASE[msg.phase],
      touchPoints: msg.points.map(p => ({ x: p.x * width, y: p.y * height, id: p.id })),
    });
  }
  if (msg.type === 'wheel') {
    return cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: msg.x * width, y: msg.y * height, deltaX: 0, deltaY: msg.dy });
  }
  if (msg.type === 'text') {
    const expr = `window.__cbSetValue && window.__cbSetValue(${JSON.stringify(msg.value)}, ${msg.selStart}, ${msg.selEnd})`;
    return cdp.send('Runtime.evaluate', { expression: expr });
  }
  if (msg.type === 'key') {
    const k = KEYS[msg.key];
    if (!k) return;
    const base = { key: msg.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
    await cdp.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text && { text: k.text, unmodifiedText: k.text }) });
    return cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
}
