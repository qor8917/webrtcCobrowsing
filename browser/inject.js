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
  // focusout fires before the next element is focused; report the settled state
  document.addEventListener('focusout', () => setTimeout(() => emit(focusMsg()), 0), true);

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
