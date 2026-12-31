// The buttons and settings of a call beyond microphone, camera and leaving: the same for both sides.
import { setIcon } from './ui.js';
import { createAppScreen, WHY_NOT } from './app-screen.js';
import { appVersion, inApp } from './phone.js';
import { createMarks, initDrawing } from './marks.js';

// onScreen(on): our own screen is shown, or no longer. link: to invite the other side with; none when they were called. call(): the running call, once there is one.
export function initTools({ $, small, send, draw, cb, call, link, onScreen: tellScreen = () => {} }) {
  let joined = false, sharing = false, starting = false, screen = false, asking = false; // one of the two at a time: both want the whole screen

  const showPanel = on => {
    $('panel').classList.toggle('hidden', !on);
    $('settings').setAttribute('aria-expanded', on);
  };
  setIcon($('settings'), 'settings', '설정');
  $('settings').onclick = () => showPanel($('panel').classList.contains('hidden'));
  $('panel').onclick = e => { if (e.target.closest('.tile')) showPanel(false); };

  $('copy').hidden = !link;
  setIcon($('copy'), 'link', '초대 링크 복사');
  $('copy').onclick = async () => {
    // a localhost link can't be opened from the phone; the page has to be opened via the PC's LAN IP
    if (['localhost', '127.0.0.1'].includes(location.hostname)) return cb.showToast('이 주소의 링크는 폰에서 열 수 없어요. 이 페이지를 https://<PC의 IP>:8443 으로 다시 열어 주세요.');
    try { await navigator.clipboard.writeText(link); cb.showToast('초대 링크를 복사했어요'); }
    catch { prompt('초대 링크를 복사해 주세요', link); }
  };

  const theirs = () => document.body.classList.contains('peer-screen');
  function update() {
    $('share').disabled = !joined || starting || screen || asking || theirs();
    $('share').classList.toggle('off', sharing);
    setIcon($('share'), 'browse', sharing ? '코브라우징 종료' : starting ? '시작 중…' : '코브라우징');
    $('screen').disabled = !joined || !call() || starting || sharing || (theirs() && !screen) || (asking && !app); // the app's question can be taken back here
    $('screen').classList.toggle('off', screen);
    setIcon($('screen'), 'screen', screen ? '화면 공유 종료' : asking ? (app ? '화면 공유 취소' : '허용을 기다리는 중…') : '화면 공유');
  }
  $('share').onclick = () => {
    if (sharing) send({ type: 'share-stop' });
    else { starting = true; send({ type: 'share-start' }); cb.showToast('코브라우징을 시작하고 있어요'); }
    update();
  };

  // Marks over someone's own screen: as large as its picture in the page, which is the big one on both sides (style.css)
  const layer = Object.assign(document.createElement('div'), { className: 'cb-marks' });
  const frame = Object.assign(document.createElement('div'), { className: 'cb-screen' });
  const board = Object.assign(document.createElement('section'), { id: 'board' });
  frame.append(layer); board.append(frame); document.body.append(board);
  const marks = createMarks(layer);
  const shape = () => {
    const { videoWidth: w, videoHeight: h } = $(screen ? 'local' : 'remote') ?? {}; // none once the call has ended
    if (!w) return;
    frame.style.setProperty('--ar', w / h);
    marks.setWidth(w < h ? 412 : 1280); // about what a phone's and a computer's screen measure; the app draws alike (MarkOverlay.kt)
  };
  for (const id of ['local', 'remote']) $(id).addEventListener('resize', shape);
  const setScreen = (what, on) => {
    small.set(what, on);
    shape();
    if (!on) { onScreen.set(false); marks.clear(); }
  };

  // the phone or the browser is asking which screen, if any: the other side knows what we are waiting for
  const setAsking = (on, refused) => {
    if (asking === on) return;
    asking = on;
    if (on || refused) send({ type: 'screen-asking', on });
    update();
  };
  const fits = () => !sharing && !starting && !theirs();
  const screenChanged = (on, why) => { screen = on; tellScreen(on); setAsking(false, !on); if (!app) setScreen('my-screen', on); update(); cb.showToast(on ? '상대에게 내 화면이 보여요' : WHY_NOT[why] ?? '화면 공유를 끝냈어요'); };
  const app = window.CobrowseApp ? createAppScreen({ send, changed: screenChanged, fits, asks: appVersion(navigator.userAgent) >= 3,
    onShown: look => document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); }) }) : null;
  $('screen').onclick = async () => {
    if (app) { if (screen || asking) return app.stop(); setAsking(true); return app.start(); }
    if (screen) return call().stopScreen();
    if (inApp(navigator.userAgent)) return cb.showToast('앱을 새 버전으로 다시 설치하면 화면을 공유할 수 있어요');
    if (!navigator.mediaDevices.getDisplayMedia) return cb.showToast('폰 브라우저는 자기 화면을 공유할 수 없어요. PC나 앱으로 들어오면 쓸 수 있어요');
    setAsking(true);
    try { const how = await call().startScreen(screenChanged, fits); if (how !== 'on') { setAsking(false, true); cb.showToast(WHY_NOT[how]); } }
    catch (e) { setAsking(false, true); console.warn('screen', e.message); cb.showToast('화면을 공유하지 못했어요. 다른 창을 골라 다시 해 주세요'); }
  };

  const onChange = on => {
    $('draw').setAttribute('aria-pressed', on);
    $('drawing').hidden = !on;
  };
  const onBrowser = initDrawing({ layer: cb.layer, draw: cb.draw, send: draw, onChange });
  // Here too, though a phone's app draws them on its screen: when a single app is shared, Android leaves them out of the picture
  let unseen = false; // that phone shows no marks, to nobody
  const onScreen = initDrawing({ layer, draw: marks.draw, send: draw, onChange });
  setIcon($('draw'), 'draw', '화면에 그려서 설명');
  $('draw').onclick = () => (sharing ? onBrowser : onScreen).toggle();
  $('drawing').onclick = () => { onBrowser.set(false); onScreen.set(false); };

  update();
  return {
    update,
    showsScreen: () => Boolean(app?.on),
    onSharing(on) { sharing = on; starting = false; if (!on) onBrowser.set(false); update(); },
    onMessage(m) {
      if (m.type === 'joined') joined = true;
      if (m.type === 'peer-screen-asking') cb.showToast(m.on ? '상대가 화면 공유를 준비하고 있어요' : '상대가 화면 공유를 취소했어요');
      if (m.type === 'peer-screen') { unseen = m.marks === false; setScreen('peer-screen', m.on); if (unseen) onScreen.set(false); }
      if (m.type === 'peer-left') { unseen = false; setScreen('peer-screen', false); }
      if (m.type === 'mark' && !sharing && !app?.on) marks.draw({ ...m, id: `their ${m.id}` });
      app?.onMessage(m);
      $('draw').hidden = unseen;
      update();
    },
  };
}
