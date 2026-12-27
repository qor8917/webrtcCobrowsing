// The phone's own screen, in our app only (app/lib/screen_share.dart): phone browsers cannot capture it. The app captures and
// sends it to Janus on a connection of its own, which goes on while the person is in another app; this page only passes on the
// offer and the answer. changed(on, why): it started, ended, or could not start. asks: the app tells what the phone allows (0.7 on);
// without drawing over other apps nobody sees a mark, so the other side is not offered to draw.
export function createAppScreen({ send, changed, fits = () => true, bridge = globalThis.CobrowseApp, win = globalThis.window, asks = false, onShown = () => {} }) {
  let n = 0, wanted = false, on = false, why;
  const tell = m => bridge.postMessage(JSON.stringify(m));
  const askMarks = () => { if (asks && n) tell({ type: 'settings-look' }); };
  onShown(askMarks); // perhaps back from the phone's settings
  win.cobrowseApp = m => {
    if (m.type === 'offer' && !n && !fits()) { why = 'taken'; return tell({ type: 'screen-stop' }); } // allowed too late
    if (m.type === 'offer') {
      send({ type: 'screen-publish', n: ++n, jsep: { type: 'offer', sdp: m.sdp } });
      send({ type: 'call-ice', target: 'screen', candidate: null }); // all its addresses are in the offer
      askMarks();
    }
    if (m.type === 'settings' && n && typeof m.overlay === 'boolean') send({ type: 'screen-marks', on: m.overlay });
    if (m.type === 'trouble') send({ type: 'screen-trouble', detail: String(m.detail).slice(0, 300) });
    if (m.type === 'sends') send({ type: 'screen-sends', detail: String(m.detail).slice(0, 300) });
    if (m.type === 'on' && !on) { on = true; changed(true); }
    if (m.type === 'off') {
      const was = on || n > 0;
      wanted = on = false; n = 0;
      if (was) send({ type: 'screen', on: false });
      changed(false, m.why ?? why ?? (was ? undefined : 'denied')); // stopped before anything was shown: taken back
      why = undefined;
    }
  };
  return {
    get on() { return on; },
    start() { if (!wanted) { wanted = true; tell({ type: 'screen-start' }); } },
    stop() { tell({ type: 'screen-stop' }); },
    onMessage(m) {
      if (m.type === 'mark' && on) tell(m); // drawn over whatever the person has open
      if (m.type === 'screen-answer' && m.n === n) tell({ type: 'screen-answer', sdp: m.jsep.sdp });
      if (m.type === 'joined' && !m.published && wanted) tell({ type: 'screen-again' }); // the server let go of it
    },
  };
}
export const WHY_NOT = { taken: '상대가 먼저 화면을 보여 주고 있어요. 끝난 뒤에 다시 눌러 주세요', system: '이 컴퓨터가 화면 녹화를 막고 있어요. 컴퓨터 설정에서 이 브라우저의 화면 기록을 허용한 뒤 다시 눌러 주세요', denied: '화면 공유를 취소했어요', failed: '화면 공유가 끊겼어요. 다시 눌러 주세요', ios: '아이폰 화면 공유는 아직 준비 중이에요' };
