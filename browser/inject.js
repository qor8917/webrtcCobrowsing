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

  // Private fields: drawn as dots by Chrome itself, so what is in them never gets into the picture. Passwords from the
  // start, others when the customer asks (__cbPrivate); they stay so until the customer opens them.
  const DOTS = '-webkit-text-security', closed = new Set(), opened = new WeakSet();
  function close(el) {
    closed.add(el);
    if (el.style.getPropertyValue(DOTS) !== 'disc' || !el.style.getPropertyPriority(DOTS)) el.style.setProperty(DOTS, 'disc', 'important');
  }
  // what is in one is not reported to anybody, only a number the customer's page knows it by (fid)
  const fids = new WeakMap();
  const fid = el => { if (!fids.has(el)) fids.set(el, Math.random().toString(36).slice(2)); return fids.get(el); };
  const content = el => (isClosed(el) ? { private: true, fid: fid(el) } : { private: false, value: valueOf(el) });
  const isClosed = el => { if (el && el.type === 'password' && !opened.has(el)) close(el); return closed.has(el); };

  let last = '';
  function scan() {
    const W = innerWidth, H = innerHeight, items = [];
    for (const el of document.querySelectorAll('input, textarea, [contenteditable]')) {
      if (!isEditable(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= H || r.left >= W) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      const x = Math.max(0, r.left), y = Math.max(0, r.top);
      items.push({ x: x / W, y: y / H, w: (Math.min(W, r.right) - x) / W, h: (Math.min(H, r.bottom) - y) / H, inputType: kind(el), ...content(el) });
      if (items.length >= 50) break;
    }
    // viewH: how much of the window the page takes, in screen px (tabs.js); innerHeight is in the page's own, zoomed, px
    const v = visualViewport, viewH = Math.round(v.height * v.scale * devicePixelRatio);
    const json = JSON.stringify({ type: 'editables', items, viewH });
    if (json !== last) { last = json; emit(JSON.parse(json)); }
  }
  let pending = false;
  const schedule = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; scan(); }, 200); };
  addEventListener('scroll', schedule, true);
  addEventListener('resize', schedule);
  addEventListener('input', schedule, true);
  addEventListener('load', schedule);
  new MutationObserver(list => {
    // before the next picture is drawn: a password now shown as text, a style the site took away
    for (const r of list) if (r.attributeName === 'type' && r.oldValue === 'password' && !opened.has(r.target)) close(r.target);
    closed.forEach(close);
    schedule();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
  schedule();

  // does the site have a phone layout? (tabs.js #metrics) Chrome's own pages, e.g. the new tab's, fit any width.
  const layout = () => emit({ type: 'layout', phone: !location.protocol.startsWith('http') || /device-width|initial-scale/.test(document.querySelector('meta[name=viewport]')?.content) });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', layout); else layout();

  function focusMsg() {
    const el = document.activeElement;
    if (!isEditable(el)) return { type: 'focus', editable: false };
    const m = { type: 'focus', editable: true, inputType: kind(el), ...content(el) };
    try { if (typeof el.selectionStart === 'number') { m.selStart = el.selectionStart; m.selEnd = el.selectionEnd; } } catch (e) {}
    return m;
  }
  // in front now: this tab was chosen, or its window got the keyboard back (from the address bar, another window)
  const inFront = () => { if (!document.hidden) { emit({ type: 'active' }); window.__cbRescan(); } };
  document.addEventListener('visibilitychange', inFront);
  addEventListener('focus', e => { if (e.target === window) inFront(); }, true);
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
  // out of a private field nothing is copied, or dragged to where it can be read
  const fromClosed = e => {
    const at = getSelection();
    return [e.target, document.activeElement].some(isClosed) || [...closed].some(el => el.isContentEditable && at.containsNode(el, true));
  };
  const keepIn = e => { if (!fromClosed(e)) return false; e.preventDefault(); e.stopImmediatePropagation(); return true; };
  document.addEventListener('dragstart', keepIn, true);
  const onCopy = e => { if (keepIn(e)) return; const text = String(getSelection()).slice(0, 100000); if (text) emit({ type: 'clipboard', text }); };
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);
  // focusout fires before the next element is focused; report the settled state
  // (not when the whole page lost the keyboard: the field is still its active one, but the address bar is being typed in)
  document.addEventListener('focusout', () => setTimeout(() => { if (document.hasFocus()) emit(focusMsg()); }, 0), true);
  // a new document (e.g. Enter submitted a search) starts unfocused, and the old one sends no focusout on unload
  emit(focusMsg());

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
  window.__cbClosed = () => isClosed(document.activeElement);
  window.__cbPrivate = on => {
    const el = document.activeElement;
    if (!isEditable(el)) return;
    if (on) { opened.delete(el); close(el); }
    else { closed.delete(el); opened.add(el); el.style.removeProperty(DOTS); }
    scan();
    emit({ ...focusMsg(), valueOnly: true });
  };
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
