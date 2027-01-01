// Shared-browser viewer: Janus stream (its own RTCPeerConnection, never the call's). Tabs, address bar, alerts and
// lists are Chrome's own, in the video.
import { RTC, createRetry } from './lib.js';
import { readingTime } from './ui.js';
import { playRemote, askTapToUnmute } from './call.js';
import { createMarks } from './marks.js';
import { createGate } from './sound-gate.js';

const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

export function initCobrowse({ send, role, root, onSharing = () => {}, gate = createGate({ ua: '' }) }) {
  let sounds = []; // of the shared browser, at the gate
  let pc = null;
  const tryShare = createRetry();

  const video = h('video', { poster: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', autoplay: true, playsInline: true }); // not muted: the shared Chrome's sound plays here
  // in the overlay: what the layer does not take for itself (the wheel) goes on to the shared page
  const layer = h('div', { className: 'cb-marks' });
  const marks = createMarks(layer);
  const overlay = h('div', { className: 'cb-overlay' }, layer);
  const screen = h('div', { className: 'cb-screen' }, video, overlay);
  const toast = h('div', { className: 'cb-toast hidden' });
  const sheet = h('div', { className: 'cb-sheet hidden' });
  const box = h('div', { className: 'cb' }, screen, sheet);
  root.append(box);
  document.body.append(toast); // seen without a share too: why one could not start

  video.addEventListener('resize', () => {
    screen.style.setProperty('--ar', video.videoWidth / video.videoHeight);
  });

  function showToast(text) {
    toast.textContent = text;
    toast.classList.remove('hidden');
    clearTimeout(showToast.t);
    showToast.t = setTimeout(() => toast.classList.add('hidden'), readingTime(text));
  }

  // What a site asks of this device. Every one needs a tap on this device (iOS won't open pickers from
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

  const quiet = () => sounds.splice(0).forEach(s => s.end());
  function stop() {
    closeSheet();
    marks.clear();
    geoAllowed.clear(); // a new share is a new browser: ask again
    pc?.close();
    pc = null;
    quiet();
    video.srcObject = null;
    onSharing(false);
  }

  async function onOffer(jsep) {
    pc?.close();
    quiet();
    const me = pc = new RTCPeerConnection(RTC);
    const under = tryShare(me, () => pc === me, () => send({ type: 'share-again' })); // the server makes the next one
    pc.onicecandidate = e => send({ type: 'share-ice', candidate: e.candidate });
    const remote = new MediaStream(); // video + audio tracks, however Janus groups them
    pc.ontrack = e => {
      // play each frame as soon as it can: key press -> visible change measured 128ms -> 95ms (median).
      // Audio keeps its buffer. Browsers without it ignore the property.
      if (e.track.kind === 'video') e.receiver.jitterBufferTarget = 0;
      const start = () => {
        remote.addTrack(e.track);
        if (video.srcObject === remote) return;
        video.srcObject = remote;
        playRemote(video, askTapToUnmute);
      };
      if (e.track.kind === 'audio') sounds.push(gate.play(start, () => remote.removeTrack(e.track))); // after the microphone
      else start();
    };
    await pc.setRemoteDescription(jsep);
    await pc.setLocalDescription(await pc.createAnswer());
    send({ type: 'share-answer', jsep: { type: 'answer', sdp: pc.localDescription.sdp } });
    under();
    onSharing(true);
  }

  const ERRORS = { busy: '지금은 코브라우징이 모두 사용 중이에요. 잠시 뒤에 다시 해 주세요', timeout: '코브라우징을 시작하지 못했어요. 다시 눌러 주세요', failed: '코브라우징이 끊겼어요. 다시 시작해 주세요' };

  return {
    video, overlay, box, showToast, layer, draw: marks.draw,
    get pc() { return pc; },
    async onMessage(m) {
      switch (m.type) {
        case 'share-offer': return onOffer(m.jsep);
        case 'share-size': return marks.setWidth(m.w);
        case 'share-stopped': return stop();
        case 'share-error': stop(); return showToast(ERRORS[m.reason] ?? ERRORS.failed);
        case 'mark': return marks.draw({ ...m, id: `their ${m.id}` }); // both may be drawing, and both count from 0
        case 'notice': return showToast(m.text);
        case 'clipboard': return navigator.clipboard?.writeText(m.text).catch(() => {});
        case 'filechooser': return showFileChooser(m);
        case 'geo-request': return showGeo(m);
      }
    },
  };
}
