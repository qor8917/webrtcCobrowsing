// The cat photos in a call: either one asks in writing, and both see what is found (server/photos/view.js). The server
// says what is shown, so both screens are the same. All words from it go in as text, never as HTML.
import { readingTime, setIcon } from './ui.js';

const LOOKING = '찾고 있어요', SHARING = '화면 공유를 끝내면 사진을 볼 수 있어요';
const NEAR = '딱 맞는 사진은 없어요. 비슷한 사진이에요', NONE = '맞는 사진이 없어요';
const ERRORS = { empty: '아직 올린 사진이 없어요', down: '지금은 사진을 찾을 수 없어요', sharing: SHARING, busy: '앞 질문을 아직 찾고 있어요' };

const dayOf = takenOn => {
  const [y, m, d] = (takenOn ?? '').split('-').map(Number);
  return d ? `${y}년 ${m}월 ${d}일` : '날짜 모름';
};

// An extra: whatever is wrong with it, the call's page goes on without
export function initPhotos(parts) {
  try { return createPhotos(parts); } catch (e) {
    console.error('photos', e);
    return { onMessage() {}, onSharing() {}, back: () => false };
  }
}

function createPhotos({ $, small, send, room, showToast, doc = document, win = window }) {
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(doc.createElement(tag), props); n.append(...kids); return n; };
  const named = (n, label) => { n.setAttribute('aria-label', label); return n; };
  const press = (className, textContent, onclick) => el('button', { type: 'button', className, textContent, onclick });
  const { body } = doc, button = $('photo');

  const chips = el('div', { className: 'photos-chips' });
  const note = el('p', { className: 'photos-note' });
  const day = el('span', { className: 'photos-day' });
  const bigHead = el('div', { className: 'photos-chips', hidden: true }, press('photos-back', '목록으로', () => openBig(null)), day);
  const grid = el('div', { className: 'photos-grid' });
  const none = el('p', { className: 'photos-none', textContent: NONE });
  const more = press('photos-more', '더 보기', () => send({ type: 'photo-more' }));
  const list = el('div', { className: 'photos-list' }, grid, none, more);
  const picture = el('img', { alt: '', draggable: false });
  const lost = el('p', { className: 'photos-none', textContent: '사진을 불러오지 못했어요', hidden: true });
  const big = el('div', { className: 'photos-big', hidden: true }, picture, lost);
  const section = named(el('section', { id: 'photos', hidden: true },
    el('div', { className: 'photos-top' }, el('div', { className: 'photos-said' }, chips, note, bigHead), named(press('photos-x', '✕', () => close()), '사진 닫기')),
    el('div', { className: 'photos-body' }, list, big)), '고양이 사진');
  note.setAttribute('role', 'status');

  const toButtons = el('button', { type: 'button', className: 'round', onclick: () => closeForm() }, el('span', { className: 'icon' }));
  setIcon(toButtons, 'more', '통화 버튼 보기');
  const input = named(el('input', { type: 'text', className: 'photo-text', placeholder: '어떤 사진을 찾을까요?', maxLength: 200, autocomplete: 'off', enterKeyHint: 'search' }), '어떤 사진을 찾을까요?');
  const form = el('form', { id: 'photo-form', hidden: true }, toButtons, input, el('button', { type: 'submit', textContent: '찾기' }));
  const line = el('p', { id: 'photo-say', hidden: true });
  line.setAttribute('role', 'status');
  body.append(section, form, line);

  let asking = false, shown = null, looking = false, timer = null, watcher = null;
  const tiles = new Map(); // by photo: a picture that is there is not fetched again

  function say(words, passing) {
    clearTimeout(timer);
    line.textContent = words;
    line.hidden = !words;
    if (passing) timer = setTimeout(() => say(looking ? LOOKING : ''), readingTime(words));
  }

  // ---- the line to write in: at the very bottom, and above a phone's keyboard, which covers the page ----
  const vv = win.visualViewport;
  function fit() {
    const zoomed = (vv?.scale ?? 1) > 1.01, top = vv && !zoomed ? Math.max(0, vv.offsetTop) : 0;
    const under = vv && !zoomed ? Math.max(0, win.innerHeight - vv.height - top) : 0;
    for (const [name, px] of [['--vt', top], ['--kb', under], ['--foot', form.offsetHeight]]) {
      if (asking) body.style.setProperty(name, `${Math.round(px)}px`); else body.style.removeProperty(name);
    }
  }
  for (const type of ['resize', 'scroll']) vv?.addEventListener(type, fit);
  win.addEventListener('resize', fit);
  function openForm() {
    if (body.classList.contains('full')) return showToast(SHARING);
    if ($('settings')?.getAttribute('aria-expanded') === 'true') $('settings').click();
    asking = true;
    form.hidden = false;
    body.classList.add('photo-asking');
    input.focus(); // still in the tap: a phone opens its keyboard for nothing else
    input.select(); // the question before: writing replaces it
    fit();
    holdBack();
  }
  function closeForm() {
    asking = false;
    input.blur();
    form.hidden = true;
    body.classList.remove('photo-asking');
    fit();
    holdBack();
  }
  button.onclick = openForm;
  setIcon(button, 'photo', '고양이 사진 찾기');
  // The Enter that ends a Hangul syllable belongs to the keyboard (229): sent then, the question would go out twice or
  // unfinished. 13 while composing is the search key of a phone, which has no second Enter: the text is complete by then.
  input.onkeydown = e => { if (e.key === 'Enter' && (e.keyCode === 229 || (e.isComposing && e.keyCode !== 13))) e.preventDefault(); };
  form.onsubmit = e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    send({ type: 'photo-ask', text });
    if (win.matchMedia('(pointer: coarse)').matches) input.blur(); // the keyboard would cover what is found
  };

  // ---- what was found ----
  const address = (id, size) => `/photos/media/${Number(id)}?room=${encodeURIComponent(room)}&size=${size}`;
  function tileOf({ id, takenOn }) {
    let tile = tiles.get(id);
    if (!tile) {
      const img = el('img', { alt: '', loading: 'lazy', draggable: false });
      tile = { img, wanted: true, button: el('button', { type: 'button', className: 'photo-tile', onclick: () => openBig(id) }, img) };
      img.onerror = () => { tile.wanted = true; tile.button.classList.add('gone'); }; // removed, or the line was cut: asked for again with the next result
      tiles.set(id, tile);
    }
    if (tile.wanted) {
      tile.wanted = false;
      tile.button.classList.remove('gone');
      tile.img.src = address(id, 'thumb');
    }
    named(tile.button, `${dayOf(takenOn)} 사진 크게 보기`);
    return tile.button;
  }
  let bigOf = null; // the photo whose large picture is there
  picture.onerror = () => { bigOf = null; lost.hidden = false; };
  function showBig(id) {
    big.hidden = bigHead.hidden = id === null;
    chips.hidden = id !== null;
    note.hidden = id !== null || !note.textContent;
    list.inert = id !== null;
    if (id === null || id === bigOf) return;
    lost.hidden = true;
    picture.removeAttribute('src'); // not the one before while this one comes
    picture.src = address(id, 'large');
    picture.alt = '고양이 사진';
    bigOf = id;
  }
  function openBig(id) {
    send({ type: 'photo-open', id });
    if (id !== null || !shown) return;
    shown.open = null; // back is at once
    showBig(null);
  }
  function show(m) {
    const first = shown?.items[0]?.id;
    shown = m;
    chips.replaceChildren(...m.chips.map(({ key, label }) => named(press('photos-chip', `${label} ✕`, () => send({ type: 'photo-drop', key })), `${label} 조건 빼기`)));
    note.textContent = !m.exact && m.items.length ? NEAR : '';
    none.hidden = m.items.length > 0;
    more.hidden = !m.more;
    for (const id of tiles.keys()) if (!m.items.some(i => i.id === id)) tiles.delete(id);
    const buttons = m.items.map(tileOf);
    if (buttons.length !== grid.children?.length || buttons.some((b, i) => b !== grid.children[i])) grid.replaceChildren(...buttons);
    if (m.items[0]?.id !== first) list.scrollTop = 0;
    day.textContent = dayOf(m.items.find(i => i.id === m.open)?.takenOn);
    showBig(m.open);
    section.hidden = false;
    small.set('photos', true);
    holdBack();
  }
  function hide() {
    if (!shown) return;
    shown = null;
    section.hidden = true;
    showBig(null);
    picture.removeAttribute('src');
    bigOf = null;
    grid.replaceChildren();
    tiles.clear();
    small.set('photos', false);
    holdBack();
  }
  function close() {
    send({ type: 'photo-close' });
    hide();
    closeForm();
  }
  // the call is over for them, or a screen takes the place
  function shut() {
    looking = false;
    say('');
    hide();
    if (asking) closeForm();
  }

  // ---- the phone's back button: closes what is open here, one thing at a time, before it says anything of the call ----
  function back() {
    if (shown && shown.open !== null) openBig(null);
    else if (shown) close();
    else if (asking) closeForm();
    else return false;
    return true;
  }
  // Chrome tells of its back button (and Esc) without the history, where an entry added without a tap does not count and
  // the next press would leave the call. Elsewhere, and in our app, guardBack (ui.js) asks back().
  function holdBack() {
    const open = asking || Boolean(shown);
    if (open && !watcher && win.CloseWatcher) {
      watcher = new win.CloseWatcher();
      watcher.onclose = () => { watcher = null; back(); holdBack(); };
    } else if (!open && watcher) {
      watcher.destroy();
      watcher = null;
    }
  }

  function onMessage(m) {
    switch (m.type) {
      case 'photo-ready': button.hidden = false; return;
      case 'joined': if (!m.peerPresent) { button.hidden = true; shut(); } return;
      case 'peer-joined': button.hidden = true; return; // photo-ready follows, if it is still that kind of call
      case 'peer-left': button.hidden = true; return shut();
      case 'peer-screen': return m.on ? shut() : undefined;
      case 'photo-busy': looking = true; return say(LOOKING);
      case 'photo-result': looking = false; say(''); return show(m);
      case 'photo-closed': if (looking) say(''); looking = false; return hide();
      case 'photo-error':
        if (m.reason !== 'busy') looking = false;
        return say(ERRORS[m.reason] ?? ERRORS.down, true);
    }
  }
  return {
    onMessage(m) { try { onMessage(m); } catch (e) { console.error('photos', e); } }, // the call's own handlers come after
    onSharing(on) { if (on) shut(); },
    back,
  };
}
