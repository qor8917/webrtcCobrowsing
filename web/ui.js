// What both call pages share: the round buttons at the bottom, the small picture that can be dragged, and leaving.
import { toggleTrack } from './call.js';
import { keepInside } from './lib.js';

const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const SLASH = '<path d="M4 4l16 16"/>';
const MIC = '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>';
const CAM = '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="M15 10.5l6-3.5v10l-6-3.5z"/>';
const ICONS = {
  leave: svg('<path d="M9 4H5v16h4M10 12h10M16 8l4 4-4 4"/>'),
  mic: svg(MIC), 'mic-off': svg(MIC + SLASH),
  cam: svg(CAM), 'cam-off': svg(CAM + SLASH),
  flip: svg('<path d="M4 10a8 8 0 0 1 14-3l2 2M20 14a8 8 0 0 1-14 3l-2-2"/><path d="M20 4v5h-5M4 20v-5h5"/>'),
  settings: svg('<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="3"/><circle cx="8" cy="17" r="3"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>'),
  weak: svg('<path d="M5 19v-3M10 19v-6"/><path d="M15 19v-9M20 19V6" opacity=".35"/>'),
  draw: svg('<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M13 8l3 3"/>'),
  more: svg('<circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/>'),
  browse: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8.5h18M10 11.5l2 6 1.4-2.6 2.6-1.4z"/>'),
  screen: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 13V8M9.5 10L12 7.5l2.5 2.5"/>'),
};
export function setIcon(button, icon, label) {
  button.querySelector('.icon').innerHTML = ICONS[icon];
  const text = button.querySelector('.label');
  if (text) text.textContent = label;
  else { button.setAttribute('aria-label', label); button.title = label; }
}

// The mic and camera buttons work once the call has its stream.
export function initControls({ $, leave }) {
  setIcon($('leave'), 'leave', '나가기');
  setIcon($('mic'), 'mic', '마이크 끄기');
  setIcon($('cam'), 'cam', '비디오 끄기');
  $('leave').onclick = leave;
  return (stream, { switchCamera, showToast } = {}) => {
    if ($('flip')) initFlip($('flip'), switchCamera, showToast);
    for (const [id, kind, name] of [['mic', 'audio', '마이크'], ['cam', 'video', '비디오']]) {
      $(id).disabled = false;
      $(id).onclick = () => {
        const on = toggleTrack(stream, kind);
        setIcon($(id), on ? id : id + '-off', `${name} ${on ? '끄기' : '켜기'}`);
        $(id).classList.toggle('off', !on);
        if (kind === 'video') $('local').classList.toggle('dark', !on);
      };
    }
  };
}

// Front and back camera: for what has both, a phone or a tablet.
async function initFlip(button, switchCamera, showToast) {
  setIcon(button, 'flip', '카메라 전환');
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  button.hidden = cams.length < 2 || !matchMedia('(pointer: coarse)').matches;
  button.onclick = async () => {
    button.disabled = true;
    const ok = await switchCamera().catch(e => { console.error(e); return false; });
    button.disabled = false;
    if (!ok) showToast('카메라를 바꾸지 못했어요');
  };
}

// Why the picture got worse. In words for a moment, then only a sign for as long as it lasts; never in the way of a touch.
export function initNet() {
  const el = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'net', hidden: true, innerHTML: ICONS.weak + '<span role="status"></span>' }));
  const text = el.querySelector('span');
  let timer;
  return m => {
    if (m.type !== 'net-state') return;
    const words = m.faceOff ? '통신이 약해서 얼굴 영상을 잠시 껐어요' : m.self ? '통신이 약해서 화질을 낮췄어요' : m.peer ? '상대방 통신이 약해요' : '';
    el.hidden = !words;
    if (words === text.textContent) return;
    text.textContent = words;
    el.classList.remove('brief');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.add('brief'), 4000);
  };
}

// The one small picture. It can be dragged from the start, and a share adds no other: the shared screen covers the
// big face, so the same small picture, where it stands, shows the other side instead of us (once there is one). So does our
// own screen while we show it; when the other side shows theirs, the small picture stays ours.
// The shared screen also covers the place of the buttons: a tap on the small picture (or its dots) brings them up over it.
const FULL = ['sharing', 'my-screen', 'peer-screen']; // a screen fills the page: the shared browser, our own, theirs
export function initSmall({ $ }) {
  const both = [$('local'), $('remote')];
  const { classList } = document.body;
  let timer;
  const showBar = on => {
    clearTimeout(timer);
    if (!$('more')) return; // the call has ended meanwhile, and its page with it
    classList.toggle('quiet', !on);
    $('more').setAttribute('aria-expanded', on);
    if (on) timer = setTimeout(() => showBar(settingsOpen()), 3000);
  };
  const settingsOpen = () => $('settings')?.getAttribute('aria-expanded') === 'true';
  const toggleBar = () => {
    if (settingsOpen()) $('settings').click();
    showBar(classList.contains('quiet'));
  };
  setIcon($('more'), 'more', '버튼 보기');
  $('more').onclick = toggleBar;
  // still in use: start the wait again
  for (const t of ['pointerdown', 'pointermove', 'click', 'keydown']) $('bar').addEventListener(t, () => { if (classList.contains('full')) showBar(true); });
  const shown = () => $(classList.contains('my-screen') || (classList.contains('sharing') && $('remote')?.classList.contains('live')) ? 'remote' : 'local');
  let off = { x: 0, y: 0 }, drag = null;
  const move = to => {
    const r = shown()?.getBoundingClientRect(); // none once the call has ended
    if (!r?.width) return;
    off = keepInside(to, { left: r.left - off.x, top: r.top - off.y, width: r.width, height: r.height },
      { width: innerWidth, height: $('bar').getBoundingClientRect().top });
    document.body.style.setProperty('--dx', off.x + 'px');
    document.body.style.setProperty('--dy', off.y + 'px');
  };
  const fit = () => move(off);
  for (const el of both) {
    el.addEventListener('pointerdown', e => {
      if (el !== shown()) return;
      drag = { x: e.clientX - off.x, y: e.clientY - off.y, from: e, moved: false };
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    el.addEventListener('pointermove', e => {
      if (!drag) return;
      drag.moved ||= Math.hypot(e.clientX - drag.from.clientX, e.clientY - drag.from.clientY) > 6; // a tap is never quite still
      if (drag.moved) move({ x: e.clientX - drag.x, y: e.clientY - drag.y });
    });
    el.addEventListener('pointerup', () => {
      const tapped = drag && !drag.moved;
      drag = null;
      if (tapped && classList.contains('full')) toggleBar();
    });
    for (const t of ['pointercancel', 'lostpointercapture']) el.addEventListener(t, () => { drag = null; }); // lost: the other side came or went
    el.addEventListener('resize', fit); // the picture itself changed shape
  }
  addEventListener('resize', fit);
  return {
    set(what, on) {
      if (on === classList.contains(what)) return;
      drag = null;
      classList.toggle(what, on);
      const full = FULL.some(c => classList.contains(c));
      classList.toggle('full', full);
      showBar(!full || settingsOpen()); // a share starts without the buttons; a call always has them
      if (!full) clearTimeout(timer);
      fit();
    },
  };
}

// Out of the call: the camera light goes off and the other side is told at once.
// go: straight on to that page instead of a last screen here
export async function endCall({ sock, channel, call, unguard, go, home, homeText = '새 상담 만들기', title }, win = globalThis) {
  sock.send({ type: 'leave' });
  sock.close();
  channel.close();
  call?.close();
  if (go) { await unguard?.(); return win.location.replace(go); }
  unguard?.();
  const button = (textContent, onclick) => Object.assign(document.createElement('button'), { type: 'button', textContent, onclick });
  const box = Object.assign(document.createElement('main'), { className: 'ended' });
  box.append(Object.assign(document.createElement('h1'), { textContent: title }));
  if (home) box.append(button(homeText, () => { location.href = home; }));
  document.body.className = 'call';
  document.body.replaceChildren(box);
}

// The other person is looking at another app: their phone stops the camera, and without a word that looks broken.
export function initAway() {
  const el = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'away', hidden: true, textContent: '상대방이 다른 앱을 보고 있어요. 돌아오면 이어져요' }));
  el.setAttribute('role', 'status');
  const show = on => { el.hidden = !on; document.body.classList.toggle('peer-away', on); };
  return m => {
    if (m.type === 'peer-away') show(m.away);
    if (m.type === 'peer-left') show(false);
  };
}

// The phone's back button is easy to hit in a call: the first press only says what a second one would do.
// Returns what takes the guard away again, done when it is gone.
export function guardBack(showToast, win = window) {
  let on = true, held = true, timer, gone;
  win.history.pushState(null, '');
  win.addEventListener('popstate', () => {
    if (!on) return gone?.();
    held = false;
    showToast('한 번 더 누르면 통화에서 나가요');
    timer = setTimeout(() => { held = true; win.history.pushState(null, ''); }, 2500);
  });
  return () => new Promise(done => {
    if (!on) return done();
    on = false;
    clearTimeout(timer);
    if (!held) return done();
    gone = done;
    setTimeout(done, 500); // never stuck here
    win.history.back();
  });
}

// The leave button is one tap away from ending it all: ask first. Closing the question (also the phone's back button) stays.
export function askLeave({ title, text, yes, no, calm = false }, leave, doc = document) {
  let open = false;
  const el = (tag, props, ...kids) => { const e = Object.assign(doc.createElement(tag), props); e.append(...kids); return e; };
  return () => {
    if (open) return;
    open = true;
    const box = el('dialog', { className: calm ? 'ask calm' : 'ask', onclose: () => { open = false; box.remove(); } },
      el('h2', { id: 'ask-title', textContent: title }), el('p', { textContent: text }),
      el('div', {}, el('button', { type: 'button', textContent: no, onclick: () => box.close() }), el('button', { type: 'button', id: 'leave-yes', textContent: yes, onclick: () => { box.close(); leave(); } })));
    box.setAttribute('aria-labelledby', 'ask-title');
    doc.body.append(box);
    box.showModal();
  };
}

// Milliseconds a passing notice stays: longer words need longer.
export const readingTime = text => Math.min(10_000, Math.max(3000, 1200 + text.length * 90));

export const cameraTrouble = e => ({
  NotAllowedError: '주소창 왼쪽 버튼을 눌러 카메라와 마이크를 허용한 다음, 새로고침해 주세요.',
  NotFoundError: '이 기기에서 카메라나 마이크를 찾지 못했어요. 연결을 확인하고 새로고침해 주세요.',
  NotReadableError: '다른 앱이 카메라나 마이크를 쓰고 있어요. 그 앱을 닫고 새로고침해 주세요.',
}[e.name] ?? '잠시 뒤에 새로고침해 주세요. 계속 안 되면 브라우저를 껐다가 다시 열어 주세요.');
export const showCameraTrouble = e => askLeave({ title: '카메라와 마이크를 켜지 못했어요', text: cameraTrouble(e), yes: '새로고침', no: '닫기', calm: true }, () => location.reload())();
