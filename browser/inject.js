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
  let valuePending = false;
  addEventListener('input', e => {
    if (e.target !== document.activeElement || valuePending) return;
    valuePending = true;
    setTimeout(() => { valuePending = false; emit({ ...focusMsg(), valueOnly: true }); }, 100);
  }, true);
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

  window.__cbRescan = () => { last = ''; scan(); emit(focusMsg()); };
  window.__cbSetValue = (value, s, e) => {
    const el = document.activeElement;
    if (!isEditable(el)) return false;
    if (el.isContentEditable) {
      el.textContent = value;
      getSelection().selectAllChildren(el);
      getSelection().collapseToEnd();
    } else {
      // native setter so frameworks (React etc.) see the change
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      try { el.setSelectionRange(s, e); } catch (err) {}
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    return true;
  };
})();`;
