// Captures input on the overlay above the shared-browser video and sends it as normalized coordinates.
import { normalizePoint } from './lib.js';

export function initInput({ send, overlay, role }) {
  const rect = () => overlay.getBoundingClientRect();
  const pts = list => {
    const r = rect();
    return [...list].slice(0, 5).map(t => ({ ...normalizePoint(t.clientX, t.clientY, r), id: t.identifier % 10 }));
  };

  if (role === 'customer') {
    const onTouch = phase => e => {
      e.preventDefault(); // the page under the video must not scroll or zoom
      send({ type: 'touch', phase, points: pts(e.touches) });
    };
    overlay.addEventListener('touchstart', onTouch('start'), { passive: false });
    overlay.addEventListener('touchmove', onTouch('move'), { passive: false });
    overlay.addEventListener('touchend', onTouch('end'), { passive: false });
    overlay.addEventListener('touchcancel', onTouch('cancel'), { passive: false });
  } else {
    // the agent's mouse drives the remote page as a single finger
    let down = false;
    const p = e => [{ ...normalizePoint(e.clientX, e.clientY, rect()), id: 0 }];
    overlay.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      down = true;
      overlay.setPointerCapture(e.pointerId);
      send({ type: 'touch', phase: 'start', points: p(e) });
    });
    overlay.addEventListener('pointermove', e => { if (down) send({ type: 'touch', phase: 'move', points: p(e) }); });
    const up = e => { if (!down) return; down = false; send({ type: 'touch', phase: e.type === 'pointercancel' ? 'cancel' : 'end', points: [] }); };
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    overlay.addEventListener('wheel', e => {
      e.preventDefault();
      const { x, y } = normalizePoint(e.clientX, e.clientY, rect());
      send({ type: 'wheel', x, y, dy: Math.max(-5000, Math.min(5000, e.deltaY)) });
    }, { passive: false });
  }

  return { setEditables() {}, onFocus() {} };
}
