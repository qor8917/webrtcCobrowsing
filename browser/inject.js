// Runs in every page (main frame only). Reports editable fields and focus, and applies text from clients.
// Talks to the agent through window.__cbEmit (puppeteer exposeFunction).
export const INJECT_SRC = `(() => {
  if (window.top !== window || window.__cbInjected) return;
  window.__cbInjected = true;
  const emit = m => { try { window.__cbEmit(JSON.stringify(m)); } catch (e) {} };
  const TEXT = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
  const isEditable = el => !!el && !el.disabled && !el.readOnly &&
    ((el.tagName === 'INPUT' && TEXT.has(el.type)) || el.tagName === 'TEXTAREA' || el.isContentEditable);
  const kind = el => el.tagName === 'INPUT' ? el.type : el.tagName === 'TEXTAREA' ? 'textarea' : 'contenteditable';
  const valueOf = el => el.type === 'password' ? '' : String(el.isContentEditable ? el.textContent : el.value).slice(0, 1000);

  let last = '';
  function scan() {
    const W = innerWidth, H = innerHeight, items = [];
    for (const el of document.querySelectorAll('input, textarea, [contenteditable]')) {
      if (!isEditable(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= H || r.left >= W) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      items.push({ x: x / W, y: y / H, w: (Math.min(W, r.right) - x) / W, h: (Math.min(H, r.bottom) - y) / H, inputType: kind(el), value: valueOf(el) });
      if (items.length >= 50) break;
    }
    const json = JSON.stringify(items);
    if (json !== last) { last = json; emit({ type: 'editables', items }); }
  }
  let pending = false;
  const schedule = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; scan(); }, 200); };
  addEventListener('scroll', schedule, true);
  addEventListener('resize', schedule);
  addEventListener('input', schedule, true);
  addEventListener('load', schedule);
  new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  schedule();

  function focusMsg() {
    const el = document.activeElement;
    if (!isEditable(el)) return { type: 'focus', editable: false };
    const m = { type: 'focus', editable: true, inputType: kind(el), value: valueOf(el) };
    try { if (typeof el.selectionStart === 'number') { m.selStart = el.selectionStart; m.selEnd = el.selectionEnd; } } catch (e) {}
    return m;
  }
  document.addEventListener('focusin', () => emit(focusMsg()), true);
  // tell both clients when the focused field changes, so neither overwrites the other's typing with a stale value
  // the selection too: a mouse-selected range must be what the client's Backspace deletes
  let valuePending = false;
  const reportValue = () => {
    if (valuePending) return;
    valuePending = true;
    setTimeout(() => { valuePending = false; emit({ ...focusMsg(), valueOnly: true }); }, 100);
  };
  addEventListener('input', e => { if (e.target === document.activeElement) reportValue(); }, true);
  document.addEventListener('selectionchange', () => { if (isEditable(document.activeElement)) reportValue(); }, true);
  // Ctrl+C / Ctrl+X on the page: hand the text to the client that pressed it (this Chrome's clipboard is its own)
  const onCopy = () => { const text = String(getSelection()).slice(0, 100000); if (text) emit({ type: 'clipboard', text }); };
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);
  // focusout fires before the next element is focused; report the settled state
  document.addEventListener('focusout', () => setTimeout(() => emit(focusMsg()), 0), true);
  // a new document (e.g. Enter submitted a search) starts unfocused, and the old one sends no focusout on unload
  emit(focusMsg());

  // <select> and date/color inputs would open Chrome's own popup, which the clients can't use:
  // cancel it and let the clients show their own picker instead
  const PICK = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'color']);
  const pickable = el => !!el && !el.disabled && (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && PICK.has(el.type)));
  const pickTarget = e => e.target && e.target.closest ? e.target.closest('select, input') : null;
  const pickEls = new Map();
  let pseq = 0;
  addEventListener('mousedown', e => {
    const el = pickTarget(e);
    if (!pickable(el)) return;
    e.preventDefault();
    const pid = 'e' + (++pseq);
    pickEls.set(pid, el);
    const m = { type: 'pick', pid, kind: el.tagName === 'SELECT' ? 'select' : el.type };
    if (el.tagName === 'SELECT') {
      m.multiple = el.multiple;
      m.options = [...el.options].slice(0, 500).map(o => ({ value: o.value, label: o.label || o.text, selected: o.selected, disabled: o.disabled }));
    } else m.value = el.value;
    emit(m);
  }, true);
  addEventListener('click', e => { if (pickable(pickTarget(e))) e.preventDefault(); }, true);
  window.__cbPick = (pid, v) => {
    const el = pickEls.get(pid);
    pickEls.delete(pid);
    if (!el) return;
    if (el.tagName === 'SELECT' && el.multiple) {
      const vs = new Set([].concat(v));
      for (const o of el.options) o.selected = vs.has(o.value);
    } else el.value = Array.isArray(v) ? v[0] : v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // Location: the customer allows it on their device and supplies the position (natives.js geoReply sets the
  // override and the permission), then the page's real call runs.
  // shortcut: a watch gets the position as of the customer's answer, no live updates; stream positions if tracking is needed
  const geo = navigator.geolocation;
  if (geo) {
    const realGet = geo.getCurrentPosition.bind(geo), realWatch = geo.watchPosition.bind(geo), realClear = geo.clearWatch.bind(geo);
    const waiting = new Map(), watches = new Map();
    let gseq = 0, wseq = 0;
    const ask = run => { const pid = 'g' + (++gseq); waiting.set(pid, run); emit({ type: 'geo', pid, origin: location.origin }); };
    geo.getCurrentPosition = (ok, err, o) => { ask(() => realGet(ok, err, o)); };
    geo.watchPosition = (ok, err, o) => {
      const id = ++wseq;
      watches.set(id, null);
      ask(() => { if (watches.has(id)) watches.set(id, realWatch(ok, err, o)); });
      return id;
    };
    geo.clearWatch = id => { const real = watches.get(id); watches.delete(id); if (real != null) realClear(real); };
    window.__cbGeo = pid => { const run = waiting.get(pid); waiting.delete(pid); if (run) run(); };
  }

  window.__cbRescan = () => { last = ''; scan(); emit(focusMsg()); };
  window.__cbSetValue = (value, s, e) => {
    const el = document.activeElement;
    if (!isEditable(el)) return false;
    // a selection-only change (Ctrl+A, Shift+arrows on the client) must not fire a fake input event
    const changed = (el.isContentEditable ? el.textContent : el.value) !== value;
    if (el.isContentEditable) {
      if (!changed) return true;
      el.textContent = value;
      getSelection().selectAllChildren(el);
      getSelection().collapseToEnd();
    } else {
      // native setter so frameworks (React etc.) see the change
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      if (changed) Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      try { if (el.selectionStart !== s || el.selectionEnd !== e) el.setSelectionRange(s, e); } catch (err) {}
    }
    if (changed) el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    return true;
  };
})();`;
