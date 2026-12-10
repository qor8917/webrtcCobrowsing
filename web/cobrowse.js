// Shared-browser viewer: Janus stream (its own RTCPeerConnection, never the call's), tab bar and URL bar.
import { TOOLBAR_H } from './lib.js';

const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

export function initCobrowse({ send, role, root, onSharing = () => {} }) {
  let pc = null, state = { tabs: [], activeId: null };

  const video = h('video', { autoplay: true, playsInline: true, muted: true });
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
  const box = h('div', { className: 'cb' }, toolbar, screen, tabList, toast);
  root.append(box);

  urlForm.onsubmit = e => {
    e.preventDefault();
    if (urlInput.value.trim()) send({ type: 'nav', action: 'go', url: urlInput.value });
    urlInput.blur();
  };
  urlInput.onfocus = () => urlInput.select();
  video.addEventListener('resize', () => screen.style.setProperty('--ar', `${video.videoWidth} / ${video.videoHeight}`));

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

  function stop() {
    pc?.close();
    pc = null;
    video.srcObject = null;
    onSharing(false);
  }

  async function onOffer(jsep) {
    pc?.close();
    pc = new RTCPeerConnection();
    pc.onicecandidate = e => send({ type: 'share-ice', candidate: e.candidate });
    pc.ontrack = e => { video.srcObject = e.streams[0] ?? new MediaStream([e.track]); };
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
        case 'share-offer': return onOffer(m.jsep);
        case 'share-stopped': return stop();
        case 'share-error': stop(); return showToast(ERRORS[m.reason] ?? '공유 오류');
        case 'state': state = m; return renderTabs();
        case 'notice': return showToast(m.text);
      }
    },
  };
}
