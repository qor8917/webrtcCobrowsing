// The phone's own screen, in our app only (app/lib/screen_share.dart): phone browsers cannot capture it. The app captures and
// sends it to Janus on a connection of its own, which goes on while the person is in another app; this page only passes on the
// offer and the answer. changed(on, why): it started, ended, or could not start.
export function createAppScreen({ send, changed, bridge = globalThis.CobrowseApp, win = globalThis.window }) {
  let n = 0, wanted = false, on = false;
  const tell = m => bridge.postMessage(JSON.stringify(m));
  win.cobrowseApp = m => {
    if (m.type === 'offer') {
      send({ type: 'screen-publish', n: ++n, jsep: { type: 'offer', sdp: m.sdp } });
      send({ type: 'call-ice', target: 'screen', candidate: null }); // all its addresses are in the offer
    }
    if (m.type === 'on' && !on) { on = true; changed(true); }
    if (m.type === 'off') {
      const was = on || n > 0;
      wanted = on = false; n = 0;
      if (was) send({ type: 'screen', on: false });
      changed(false, m.why);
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
export const WHY_NOT = { denied: '화면 공유를 취소했어요', failed: '화면 공유가 끊겼어요. 다시 눌러 주세요', ios: '아이폰 화면 공유는 아직 준비 중이에요' };
