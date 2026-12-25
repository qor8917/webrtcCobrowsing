// Captures input on the overlay above the shared-browser video and sends it as normalized coordinates.
// Typing goes through a hidden local <input>: the phone's own keyboard and IME (Korean) work on it,
// and its whole value is mirrored to the focused remote field.
import { normalizePoint, hitEditable, shouldApplyRemoteValue, shouldFollowSelection, keyboardAction, keyboardClosed, pointerPath, keyMods, ownsKeys, touchId } from './lib.js';

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const INPUT_MODE = { email: 'email', url: 'url', tel: 'tel', number: 'decimal', search: 'search' };

export function initInput({ send, overlay, role, showToast }) {
  const screen = overlay.parentElement;
  const rect = () => overlay.getBoundingClientRect();
  // address: typing goes to Chrome's own address bar, not to a field of the page
  let editables = [], address = false, composing = false, pendingEnter = false, lastLocalInput = 0;
  const imeKey = e => e.isComposing || e.keyCode === 229; // 229: the key starts or feeds an IME composition

  const hidden = Object.assign(document.createElement('input'), { className: 'cb-ime', autocomplete: 'off', spellcheck: false });
  hidden.setAttribute('autocapitalize', 'off');
  hidden.setAttribute('autocorrect', 'off');
  const kbdBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'cb-kbd hidden', textContent: '⌨ 키보드 열기' });
  screen.append(hidden, kbdBtn);

  // The customer's lock, above the keyboard while they type in a field of the page: the agent then sees dots there.
  // The picture is the same for both, so what they type is shown to them here.
  let isPrivate = false, field = false, fid;
  const typedHere = new Map(); // fid -> what they typed in a private field: the shared browser never says it back
  const keep = () => { if (isPrivate && fid) typedHere.set(fid, hidden.value); };
  const lock = Object.assign(document.createElement('div'), { className: 'cb-lock', hidden: true });
  const lockBtn = Object.assign(document.createElement('button'), { type: 'button' });
  const lockText = document.createElement('span');
  lock.append(lockText, lockBtn);
  if (role === 'customer') document.body.append(lock);
  lock.addEventListener('pointerdown', e => e.preventDefault()); // the keyboard stays
  lock.addEventListener('mousedown', e => e.preventDefault());
  lockBtn.addEventListener('click', () => send({ type: 'private', on: !isPrivate })); // shown once the shared browser says so
  function showLock() {
    lock.hidden = !field || address || document.activeElement !== hidden;
    lock.classList.toggle('on', isPrivate);
    lockBtn.textContent = isPrivate ? '가림 풀기' : '🔒 비공개로 입력';
    lockText.textContent = !isPrivate ? '' : !hidden.value ? '🔒 상담사에게 안 보여요' : hidden.type === 'password' ? '●'.repeat(hidden.value.length) : hidden.value;
    lockText.scrollLeft = lockText.scrollWidth; // the end is what is being typed
  }
  const placeLock = () => { const v = window.visualViewport; if (v) lock.style.bottom = Math.max(0, innerHeight - v.height - v.offsetTop) + 'px'; };
  window.visualViewport?.addEventListener('resize', placeLock);
  window.visualViewport?.addEventListener('scroll', placeLock);
  for (const ev of ['focus', 'blur', 'input']) hidden.addEventListener(ev, () => { if (ev === 'input') keep(); placeLock(); showLock(); });

  function openKeyboard(item) {
    if (item.private && role === 'agent') return;
    field = item.inputType !== 'address';
    isPrivate = Boolean(item.private);
    fid = item.fid;
    address = item.inputType === 'address';
    hidden.type = item.inputType === 'password' ? 'password' : 'text';
    hidden.inputMode = INPUT_MODE[item.inputType] ?? 'text';
    hidden.enterKeyHint = address ? 'go' : item.inputType === 'search' ? 'search' : 'enter';
    hidden.value = item.value ?? typedHere.get(fid) ?? '';
    if (item.x !== undefined) {
      Object.assign(hidden.style, { left: item.x * 100 + '%', top: item.y * 100 + '%', width: item.w * 100 + '%', height: item.h * 100 + '%' });
    }
    kbdBtn.classList.add('hidden');
    hidden.focus({ preventScroll: true });
    const end = hidden.value.length;
    try { hidden.setSelectionRange(end, end); } catch {}
    showLock();
  }

  function leaveAddress() { address = false; hidden.blur(); }

  const sendText = () => send({
    type: 'text', value: hidden.value,
    selStart: hidden.selectionStart ?? hidden.value.length, selEnd: hidden.selectionEnd ?? hidden.value.length,
  });
  hidden.addEventListener('input', () => { lastLocalInput = Date.now(); sendText(); });
  // a selection made here (Ctrl+A, Shift+arrows, double-click) shows on the shared page too
  hidden.addEventListener('select', () => { lastLocalInput = Date.now(); sendText(); });
  hidden.addEventListener('compositionstart', () => { composing = true; });
  hidden.addEventListener('compositionend', e => {
    composing = false;
    sendText();
    // desktop IMEs swallow the Enter that commits the composition; replay it once the text is in
    if (pendingEnter) { pendingEnter = false; send({ type: 'key', key: 'Enter' }); }
  });
  hidden.addEventListener('keydown', e => {
    if (e.isComposing) { if (e.key === 'Enter') pendingEnter = true; return; }
    // a fresh tap on the address bar selects the address there; nothing of it is in this field to delete
    if (!KEYS.has(e.key) && !(address && e.key === 'Backspace' && !hidden.value)) return;
    if (e.key === 'Enter' || e.key === 'Tab') e.preventDefault();
    send({ type: 'key', key: e.key, code: e.code, mods: keyMods(e) });
  });
  // with no field focused, keys (and shortcuts: Ctrl+A, Ctrl+C, Space, PageDown…) drive the shared page as they would locally
  const pageKey = phase => e => {
    if (!overlay.getClientRects().length || imeKey(e) || ownsKeys(document.activeElement)) return;
    e.preventDefault();
    send({ type: 'key', phase, key: e.key, code: e.code, mods: keyMods(e) });
  };
  document.addEventListener('keydown', pageKey('down'));
  document.addEventListener('keyup', pageKey('up'));
  kbdBtn.addEventListener('click', () => openKeyboard(lastFocus ?? { inputType: 'text', value: '' }));

  const pts = list => {
    const r = rect();
    return [...list].slice(0, 5).map(t => ({ ...normalizePoint(t.clientX, t.clientY, r), id: touchId(t.identifier) }));
  };

  // a PC mouse is sent as a mouse, the agent's touchscreen/pen as one finger (see pointerPath)
  let down = null, lastDown = { t: 0, x: 0, y: 0, n: 0 };
  const at = e => normalizePoint(e.clientX, e.clientY, rect());
  overlay.addEventListener('mousedown', e => {
    e.preventDefault(); // keep focus (and typing) in the hidden input
    // otherwise drop focus from local controls (a button clicked earlier would eat Space/Enter meant for the page)
    if (document.activeElement !== hidden) document.activeElement?.blur?.();
  });
  overlay.addEventListener('pointerdown', e => {
    const path = pointerPath(role, e.pointerType);
    if (e.button !== 0 || !path) return;
    down = { ...at(e), t: Date.now(), path };
    overlay.setPointerCapture(e.pointerId);
    // e.detail is 0 on pointer events, so count double/triple clicks (word/line select) here
    const clicks = Date.now() - lastDown.t < 500 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 5 ? Math.min(lastDown.n + 1, 3) : 1;
    lastDown = { t: Date.now(), x: e.clientX, y: e.clientY, n: clicks };
    if (path === 'mouse') send({ type: 'mouse', phase: 'down', ...at(e), clicks, mods: keyMods(e) });
    else send({ type: 'touch', phase: 'start', points: [{ ...at(e), id: 0 }], t: e.timeStamp });
  });
  let lastHover = 0;
  overlay.addEventListener('pointermove', e => {
    const pt = at(e);
    if (!down) {
      // Chrome's lists light up under the mouse, and only take a click from one that was seen moving onto them
      if (e.pointerType === 'mouse' && e.timeStamp - lastHover > 30) { lastHover = e.timeStamp; send({ type: 'mouse', phase: 'move', ...pt }); }
      return;
    }
    if (Math.hypot((pt.x - down.x) * rect().width, (pt.y - down.y) * rect().height) > 10) down.moved = true;
    if (down.path === 'mouse') send({ type: 'mouse', phase: 'move', ...pt, mods: keyMods(e) });
    else send({ type: 'touch', phase: 'move', points: [{ ...pt, id: 0 }], t: e.timeStamp });
  });
  const up = e => {
    if (!down) return;
    const click = !down.moved && Date.now() - down.t < 500 ? down : null;
    if (down.path === 'mouse') send({ type: 'mouse', phase: 'up', ...at(e), clicks: lastDown.n, mods: keyMods(e) });
    else send({ type: 'touch', phase: e.type === 'pointercancel' ? 'cancel' : 'end', points: [], t: e.timeStamp });
    down = null;
    // a customer's click, or a finger tap (agent on a phone), opens typing right away: a phone keyboard only opens
    // inside the tap. An agent's mouse click opens it on the focus reply.
    // The address bar sends no focus reply.
    const hit = click && e.type === 'pointerup' && hitEditable(editables, click.x, click.y);
    if (hit?.private && role === 'agent') showToast?.('고객이 가린 칸이에요');
    if (hit && (role === 'customer' || click.path === 'finger' || hit.inputType === 'address')) openKeyboard(hit);
    else if (click && address) leaveAddress();
  };
  overlay.addEventListener('pointerup', up);
  overlay.addEventListener('pointercancel', up);
  overlay.addEventListener('wheel', e => {
    e.preventDefault();
    const { x, y } = normalizePoint(e.clientX, e.clientY, rect());
    send({ type: 'wheel', x, y, dy: Math.max(-5000, Math.min(5000, e.deltaY)), mods: keyMods(e) });
  }, { passive: false });

  if (role === 'customer') {
    let tap = null;
    const onTouch = phase => e => {
      e.preventDefault(); // the page under the video must not scroll or zoom
      const points = pts(e.touches);
      send({ type: 'touch', phase, points, t: e.timeStamp });
      if (phase === 'start') tap = e.touches.length === 1 ? { ...pts(e.changedTouches)[0], t: Date.now() } : null;
      if (phase === 'move' && tap && points[0] && Math.hypot((points[0].x - tap.x) * rect().width, (points[0].y - tap.y) * rect().height) > 10) tap = null;
      if (phase === 'end' && tap && e.touches.length === 0 && Date.now() - tap.t < 500) {
        // iOS only raises the keyboard for focus() inside the tap handler itself, so decide locally now
        const hit = hitEditable(editables, tap.x, tap.y);
        if (hit) openKeyboard(hit); else if (address) leaveAddress();
        tap = null;
      }
    };
    overlay.addEventListener('touchstart', onTouch('start'), { passive: false });
    overlay.addEventListener('touchmove', onTouch('move'), { passive: false });
    overlay.addEventListener('touchend', onTouch('end'), { passive: false });
    overlay.addEventListener('touchcancel', onTouch('cancel'), { passive: false });
    // a field left focused after the keyboard was dismissed can raise it again on a later touch (scrolling)
    const vv = window.visualViewport;
    if (vv) {
      let h = vv.height;
      vv.addEventListener('resize', () => {
        if (document.activeElement === hidden && keyboardClosed(h, vv.height)) hidden.blur();
        h = vv.height;
      });
    }
  }

  let lastFocus = null;
  return {
    setEditables(items) { editables = items; },
    onFocus(m) {
      if (address) { if (m.valueOnly) return; leaveAddress(); } // the page has the keyboard now
      field = m.editable;
      isPrivate = Boolean(m.private);
      fid = m.fid;
      if (m.valueOnly && document.activeElement === hidden) keep(); // just closed, with something in it
      showLock();
      const shut = isPrivate && role === 'agent';
      if (!m.editable || shut) {
        lastFocus = null;
        kbdBtn.classList.add('hidden');
        if (document.activeElement === hidden) hidden.blur();
        return;
      }
      lastFocus = m;
      const action = keyboardAction({ role, hiddenFocused: document.activeElement === hidden, valueOnly: m.valueOnly });
      if (action === 'open') openKeyboard(m);
      else if (action === 'button') kbdBtn.classList.remove('hidden');
      else if (action === 'sync') {
        if (shouldApplyRemoteValue({ composing, lastLocalInput, now: Date.now(), remote: m.value, local: hidden.value, inputType: m.inputType })) hidden.value = m.value;
        const followSel = shouldFollowSelection({
          valueOnly: m.valueOnly, selStart: m.selStart, selEnd: m.selEnd,
          localStart: hidden.selectionStart, localEnd: hidden.selectionEnd, composing, lastLocalInput, now: Date.now(),
        });
        if (followSel) try { hidden.setSelectionRange(m.selStart, m.selEnd); } catch {}
      }
    },
  };
}
