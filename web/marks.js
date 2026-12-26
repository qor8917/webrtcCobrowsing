// One shows the other where to look: drawn over the shared picture on both pages, never on the page itself.
// A click is a ring, a drag is a highlighter; each fades by itself, so there is nothing to wipe off.
const SEND_MS = 40, MAX_POINTS = 50; // server/protocol.js `mark`
const STILL_PX = 8;
const STAY_MS = 2000;

// Pointer positions (0-1 of the screen) into messages.
export function createPen({ emit, size }) {
  let id = -1, from = null, line = false, points = [], timer = null;
  const flush = phase => {
    clearTimeout(timer);
    timer = null;
    while (points.length > MAX_POINTS) emit({ type: 'mark', id, phase: 'move', points: points.splice(0, MAX_POINTS) });
    emit({ type: 'mark', id, phase, points });
    points = [];
  };
  const round = v => Math.round(v * 1e4) / 1e4;
  return {
    down(x, y) {
      if (from) this.up(); // a second finger starts a line of its own
      id++;
      from = [x, y];
      line = false;
    },
    move(x, y) {
      if (!from) return;
      const { width, height } = size();
      const first = !line;
      line ||= Math.hypot((x - from[0]) * width, (y - from[1]) * height) > STILL_PX;
      if (!line) return;
      if (first) points.push(from.map(round));
      points.push([round(x), round(y)]);
      if (first) return flush('start');
      timer ??= setTimeout(() => flush('move'), SEND_MS);
    },
    up() {
      if (!from) return;
      if (!line) points.push(from.map(round)); // a click: only now is it known not to be a drag
      from = null;
      flush(line ? 'end' : 'start');
    },
  };
}

// Draws the messages, on one's own page as they are made and on the other's as they come.
export function createMarks(layer) {
  const SVG = 'http://www.w3.org/2000/svg';
  const marks = new Map(); // id -> { el, points, timer }
  const remove = id => { const m = marks.get(id); clearTimeout(m?.timer); m?.el.remove(); marks.delete(id); };
  function draw({ id, phase, points }) {
    if (phase === 'start') remove(id); // their page was loaded again and counts from 0
    let m = marks.get(id);
    if (!m) {
      if (!points.length) return;
      let el;
      if (phase === 'start' && points.length === 1) {
        el = Object.assign(document.createElement('div'), { className: 'cb-ring' });
        Object.assign(el.style, { left: points[0][0] * 100 + '%', top: points[0][1] * 100 + '%' });
      } else {
        el = document.createElementNS(SVG, 'svg');
        el.setAttribute('viewBox', '0 0 1 1');
        el.setAttribute('preserveAspectRatio', 'none');
        el.append(document.createElementNS(SVG, 'polyline'));
      }
      layer.append(el);
      marks.set(id, m = { el, points: [] });
    }
    m.points.push(...points);
    m.el.querySelector('polyline')?.setAttribute('points', m.points.map(p => p.join()).join(' '));
    // from the last thing heard of it, so that one whose end got lost goes too
    clearTimeout(m.timer);
    m.timer = setTimeout(() => {
      m.el.classList.add('gone');
      m.timer = setTimeout(remove, 400, id);
    }, STAY_MS);
  }
  // --u: one pixel of the shared page as this screen shows it (style.css), so a mark covers the same on both screens
  const setWidth = w => layer.style.setProperty('--u', `calc(100cqw / ${w})`);
  return { draw, setWidth, clear() { for (const id of [...marks.keys()]) remove(id); } };
}

// While it is on, the pointer draws instead of using the shared page. The wheel still scrolls it.
export function initDrawing({ layer, draw, send, onChange }) {
  const pen = createPen({ size: () => layer.getBoundingClientRect(), emit: m => { draw(m); send(m); } });
  let on = false, pointer = null;
  const at = e => { const r = layer.getBoundingClientRect(), unit = v => Math.min(1, Math.max(0, v)); return [unit((e.clientX - r.left) / r.width), unit((e.clientY - r.top) / r.height)]; };
  layer.addEventListener('pointerdown', e => {
    e.stopPropagation(); // the overlay underneath would press the shared page
    if (e.button !== 0) return;
    pointer = e.pointerId;
    layer.setPointerCapture(pointer);
    pen.down(...at(e));
  });
  layer.addEventListener('pointermove', e => { e.stopPropagation(); if (e.pointerId === pointer) pen.move(...at(e)); });
  for (const t of ['pointerup', 'pointercancel']) layer.addEventListener(t, e => {
    e.stopPropagation();
    if (e.pointerId === pointer) { pointer = null; pen.up(); }
  });
  // fingers also come as touches, which the overlay underneath sends to the shared page (web/input.js)
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) layer.addEventListener(t, e => { e.stopPropagation(); if (e.cancelable) e.preventDefault(); }, { passive: false });
  function set(v) {
    if (v === on) return;
    on = v;
    if (!on) { pointer = null; pen.up(); }
    layer.classList.toggle('drawing', on);
    onChange(on);
  }
  addEventListener('keydown', e => {
    if (!on || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation(); // not for the shared page
    set(false);
  }, { capture: true });
  return { set, toggle: () => set(!on) };
}
