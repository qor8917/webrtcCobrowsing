// Shared-browser viewer: Janus stream (its own RTCPeerConnection, never the call's), tab bar and URL bar.
import { TOOLBAR_H } from './lib.js';
import { playRemote, askTapToUnmute } from './call.js';

const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

export function initCobrowse({ send, role, root, onSharing = () => {} }) {
  let pc = null, state = { tabs: [], activeId: null };

  const video = h('video', { autoplay: true, playsInline: true }); // not muted: the shared Chrome's sound plays here
  const overlay = h('div', { className: 'cb-overlay' });
  const screen = h('div', { className: 'cb-screen' }, video, overlay);
  const tabsRow = h('div', { className: 'cb-tabs' });
  const urlInput = h('input', { type: 'text', inputMode: 'url', enterKeyHint: 'go', autocomplete: 'off', spellcheck: false, placeholder: '검색어 또는 주소 입력' });
  urlInput.setAttribute('autocapitalize', 'off');
  const urlForm = h('form', { className: 'cb-urlform' }, urlInput);
  const navBtn = (label, action, title) => h('button', { type: 'button', textContent: label, title, onclick: () => send({ type: 'nav', action }) });
  const urlRow = h('div', { className: 'cb-url' }, navBtn('‹', 'back', '뒤로'), navBtn('›', 'forward', '앞으로'), navBtn('↻', 'reload', '새로고침'), urlForm);
  const toolbar = h('div', { className: 'cb-toolbar' }, tabsRow, urlRow);
  toolbar.style.height = TOOLBAR_H + 'px';
  const tabList = h('div', { className: 'cb-tablist hidden' });
  const toast = h('div', { className: 'cb-toast hidden' });
  const sheet = h('div', { className: 'cb-sheet hidden' });
  const box = h('div', { className: 'cb' }, toolbar, screen, tabList, sheet, toast);
  root.append(box);

  urlForm.onsubmit = e => {
    e.preventDefault();
    if (urlInput.value.trim()) send({ type: 'nav', action: 'go', url: urlInput.value });
    urlInput.blur();
  };
  urlInput.onfocus = () => urlInput.select();
  video.addEventListener('resize', () => {
    screen.style.setProperty('--ar', `${video.videoWidth} / ${video.videoHeight}`);
    screen.style.setProperty('--arn', video.videoWidth / video.videoHeight); // a number, for calc() (agent page on a phone)
  });

  const favicon = url => {
    const img = h('img', { className: 'cb-fav', alt: '' });
    try { img.src = new URL(url).origin + '/favicon.ico'; } catch { img.hidden = true; }
    img.onerror = () => { img.hidden = true; };
    return img;
  };
  const tabChip = t => h('div', { className: 'cb-tab' + (t.id === state.activeId ? ' active' : ''), onclick: () => send({ type: 'tab', action: 'activate', id: t.id }) },
    favicon(t.url),
    h('span', { className: 'cb-title', textContent: t.title || t.url || '새 탭' }),
    h('button', { type: 'button', className: 'cb-close', textContent: '×', title: '탭 닫기',
      onclick: e => { e.stopPropagation(); send({ type: 'tab', action: 'close', id: t.id }); } }));
  const newBtn = () => h('button', { type: 'button', className: 'cb-new', textContent: '+', title: '새 탭', onclick: () => send({ type: 'tab', action: 'new' }) });

  function renderTabs() {
    const compact = role === 'customer' && state.tabs.length > 2;
    const active = state.tabs.find(t => t.id === state.activeId);
    tabsRow.replaceChildren(...(compact
      ? [h('button', { type: 'button', className: 'cb-count', textContent: String(state.tabs.length), title: '탭 목록', onclick: openTabList }),
         h('span', { className: 'cb-title cb-current', textContent: active?.title || active?.url || '' })]
      : state.tabs.map(tabChip)), newBtn());
    if (!tabList.classList.contains('hidden')) openTabList();
    if (document.activeElement !== urlInput) urlInput.value = active?.url ?? '';
  }
  function openTabList() {
    tabList.replaceChildren(
      h('div', { className: 'cb-tablist-head' }, h('b', { textContent: `탭 ${state.tabs.length}개` }),
        h('button', { type: 'button', textContent: '닫기', onclick: () => tabList.classList.add('hidden') })),
      ...state.tabs.map(t => {
        const row = tabChip(t);
        row.addEventListener('click', () => tabList.classList.add('hidden'));
        return row;
      }));
    tabList.classList.remove('hidden');
  }

  function showToast(text) {
    toast.textContent = text;
    toast.classList.remove('hidden');
    clearTimeout(showToast.t);
    showToast.t = setTimeout(() => toast.classList.add('hidden'), 3000);
  }

  // Native UI the video can't carry. Every one needs a tap on this device (iOS won't open pickers from
  // script), so each is a sheet; the first person to answer closes it for both.
  let sheetId = null;
  function openSheet(id, title, ...content) {
    sheetId = id;
    sheet.replaceChildren(h('div', { className: 'cb-sheet-card' }, h('div', { className: 'cb-sheet-title', textContent: title }), ...content));
    sheet.classList.remove('hidden');
  }
  function closeSheet(id) {
    if (id !== undefined && id !== sheetId) return;
    sheetId = null;
    sheet.classList.add('hidden');
    sheet.replaceChildren();
  }
  const btn = (label, onclick, primary) => h('button', { type: 'button', className: primary ? 'cb-primary' : '', textContent: label, onclick });
  const row = (...kids) => h('div', { className: 'cb-sheet-buttons' }, ...kids);

  function showDialog(m) {
    const reply = (accept, text) => { send({ type: 'dialog-reply', id: m.id, accept, ...(text !== undefined && { text }) }); closeSheet(m.id); };
    const input = h('input', { type: 'text', value: m.defaultValue ?? '' });
    const title = { alert: '알림', confirm: '확인', prompt: '입력', beforeunload: '페이지를 나갈까요?' }[m.kind] ?? '알림';
    openSheet(m.id, title, h('p', { className: 'cb-sheet-msg', textContent: m.message }),
      ...(m.kind === 'prompt' ? [input] : []),
      m.kind === 'alert' ? row(btn('확인', () => reply(true), true))
        : row(btn(m.kind === 'beforeunload' ? '머무르기' : '취소', () => reply(false)),
              btn(m.kind === 'beforeunload' ? '나가기' : '확인', () => reply(true, m.kind === 'prompt' ? input.value : undefined), true)));
  }

  // A shared site asks for the location (customer only, see server rooms.js): the customer decides once per site
  // per share, then this device's own position is sent. The device may ask its own permission too.
  const geoAllowed = new Map(); // origin -> Promise<boolean>
  async function showGeo(m) {
    let host = m.origin;
    try { host = new URL(m.origin).host; } catch {}
    if (!geoAllowed.has(m.origin)) geoAllowed.set(m.origin, new Promise(res => {
      const answer = ok => { res(ok); closeSheet(m.id); };
      openSheet(m.id, '위치 권한', h('p', { className: 'cb-sheet-msg', textContent: `${host} 사이트가 현재 위치를 요청해요. 이 기기의 위치를 보낼까요?` }),
        row(btn('차단', () => answer(false)), btn('허용', () => answer(true), true)));
    }));
    const coords = await geoAllowed.get(m.origin) && await new Promise(res => navigator.geolocation
      ? navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 })
      : res(null));
    send(coords ? { type: 'geo-reply', id: m.id, ok: true, lat: coords.latitude, lng: coords.longitude, acc: coords.accuracy } : { type: 'geo-reply', id: m.id, ok: false });
  }

  function showPick(m) {
    const reply = value => { send({ type: 'pick-reply', id: m.id, value }); closeSheet(m.id); };
    const cancel = btn('취소', () => closeSheet(m.id));
    if (m.kind === 'select' && !m.multiple) {
      openSheet(m.id, '선택', h('div', { className: 'cb-options' }, ...m.options.map(o =>
        h('button', { type: 'button', className: 'cb-option' + (o.selected ? ' selected' : ''), textContent: o.label, disabled: o.disabled, onclick: () => reply(o.value) }))),
        row(cancel));
    } else if (m.kind === 'select') {
      const boxes = m.options.map(o => ({ o, cb: h('input', { type: 'checkbox', checked: o.selected, disabled: o.disabled }) }));
      openSheet(m.id, '선택 (여러 개)', h('div', { className: 'cb-options' }, ...boxes.map(({ o, cb }) => h('label', { className: 'cb-option' }, cb, ' ' + o.label))),
        row(cancel, btn('확인', () => reply(boxes.filter(b => b.cb.checked).map(b => b.o.value)), true)));
    } else {
      const input = h('input', { type: m.kind, value: m.value ?? '' });
      openSheet(m.id, '선택', input, row(cancel, btn('확인', () => reply(input.value), true)));
    }
  }

  const MAX_FILES = 7 * 1024 * 1024;
  function showFileChooser(m) {
    const input = h('input', { type: 'file', multiple: m.multiple });
    input.onchange = async () => {
      const list = [...input.files];
      if (list.reduce((n, f) => n + f.size, 0) > MAX_FILES) return showToast('파일은 합계 7MB까지 올릴 수 있어요');
      const files = await Promise.all(list.map(f => new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve({ name: f.name, data: String(r.result).split(',')[1] ?? '' });
        r.onerror = reject;
        r.readAsDataURL(f);
      })));
      send({ type: 'file-reply', id: m.id, files });
      closeSheet(m.id);
    };
    openSheet(m.id, '파일 선택', h('label', { className: 'cb-primary cb-filebtn' }, '파일 고르기', input),
      row(btn('취소', () => { send({ type: 'file-reply', id: m.id, files: [] }); closeSheet(m.id); })));
  }

  function stop() {
    closeSheet();
    geoAllowed.clear(); // a new share is a new browser: ask again
    pc?.close();
    pc = null;
    video.srcObject = null;
    onSharing(false);
  }

  async function onOffer(jsep) {
    pc?.close();
    pc = new RTCPeerConnection();
    pc.onicecandidate = e => send({ type: 'share-ice', candidate: e.candidate });
    const remote = new MediaStream(); // video + audio tracks, however Janus groups them
    pc.ontrack = e => {
      // play each frame as soon as it can: key press -> visible change measured 128ms -> 95ms (median) on an
      // android share. Audio keeps its buffer. Browsers without it ignore the property.
      if (e.track.kind === 'video') e.receiver.jitterBufferTarget = 0;
      remote.addTrack(e.track);
      if (video.srcObject === remote) return;
      video.srcObject = remote;
      playRemote(video, askTapToUnmute);
    };
    await pc.setRemoteDescription(jsep);
    await pc.setLocalDescription(await pc.createAnswer());
    send({ type: 'share-answer', jsep: { type: 'answer', sdp: pc.localDescription.sdp } });
    onSharing(true);
  }

  const ERRORS = { 'no-customer': '고객이 접속해 있지 않아요', busy: '지금은 공유를 시작할 수 없어요 (동시 공유 한도)', timeout: '공유 브라우저가 시작되지 않았어요', failed: '공유 중 오류가 났어요' };

  return {
    video, overlay, box, showToast,
    async onMessage(m) {
      switch (m.type) {
        case 'joined': return box.classList.toggle('cb-android', m.target === 'android'); // no tab/URL bars
        case 'share-offer': return onOffer(m.jsep);
        case 'share-stopped': return stop();
        case 'share-error': stop(); return showToast(ERRORS[m.reason] ?? '공유 오류');
        case 'state': state = m; return renderTabs();
        case 'notice': return showToast(m.text);
        case 'clipboard': return navigator.clipboard?.writeText(m.text).catch(() => {});
        case 'dialog': return showDialog(m);
        case 'pick': return showPick(m);
        case 'filechooser': return showFileChooser(m);
        case 'geo-request': return showGeo(m);
        case 'dialog-close': case 'pick-close': return closeSheet(m.id);
      }
    },
  };
}
