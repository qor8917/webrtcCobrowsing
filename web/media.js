// Says in the server's log why a picture stands still: only this page knows whether the phone took the camera, the
// person left for another app, or the frames stopped on the way. Sent when something changes, at most once a second.
import { playRemote, askTapToUnmute } from './call.js';

// Per look: the message, or null when all is as it was. sent/got: frames so far; shown: how far the other side's picture has played, mine: our own small one.
export function createWatch() {
  let last = null, told = '';
  const still = { sent: 0, got: 0, shown: 0, mine: 0 };
  return now => {
    const was = last;
    last = now;
    if (!was) return null;
    // one slow second is normal
    const moves = k => (still[k] = now[k] === was[k] ? still[k] + 1 : 0) < 2;
    const { track } = now;
    const m = { type: 'media', hidden: now.hidden,
      camera: !track || track.readyState === 'ended' ? 'ended' : track.muted ? 'muted' : track.enabled ? 'live' : 'off',
      sending: moves('sent'), receiving: moves('got'), playing: moves('shown'), self: moves('mine') };
    const s = JSON.stringify(m);
    if (s === told) return null;
    told = s;
    return m;
  };
}

// Naver's in-app browser stops the videos of a page in the background and, back again, does not always start them: camera
// and connection are fine, the pictures stand still. Called once a second; fresh: there are new pictures to show.
export function createNudge(video, play) {
  let at = null, still = 0;
  return fresh => {
    if (!fresh || !video.srcObject || !video.getClientRects().length) { at = null; still = 0; return; }
    still = video.currentTime === at ? still + 1 : 0;
    at = video.currentTime;
    if (!still) return;
    if ([3, 10, 30].includes(still)) { const s = video.srcObject; video.srcObject = null; video.srcObject = s; }
    play();
  };
}

// Back from another app, a phone's camera may say that it is on and yet give no picture, for as long as one waits. Called once a
// second; can: a picture should go out now; sent, source: pictures sent, and taken from the camera, so far; limited: by the line.
// First the camera is opened again, which leaves the voice alone; then once a new connection, which does not. source in what it
// returns: whether the camera itself still gave pictures (for the log).
const AGAIN = 30, WELL = 10;
export function createMend() {
  let last = null, still = 0, well = 0, renewed = false;
  return ({ can, sent, source, limited = false }) => {
    const was = last;
    last = can ? { sent, source } : null;
    if (!can || !was) { still = 0; return null; }
    const gives = source !== was.source;
    if (sent !== was.sent) { still = 0; if (++well >= WELL) renewed = false; return null; }
    well = 0;
    if (limited && gives) { still = 0; return null; } // nothing is broken, the line carries no more
    still++;
    if (still === 8 && !renewed) { renewed = true; return { how: 'connection', source: gives }; }
    return still === 2 || still % AGAIN === 0 ? { how: 'camera', source: gives } : null;
  };
}

// sharing(): our app sends the phone's screen: they are in another app on purpose
export function startMediaWatch({ send, call, sharing = () => false }) {
  const look = createWatch(), mend = createMend();
  const local = document.getElementById('local'), remote = document.getElementById('remote');
  const own = createNudge(local, () => local.play().catch(() => {}));
  const other = createNudge(remote, () => playRemote(remote, askTapToUnmute));
  let gotBefore = 0;
  const frames = async (pc, type, key) => {
    let n = 0;
    if (pc) for (const s of (await pc.getStats()).values()) if (s.type === type && s.kind === 'video') n += s[key] ?? 0;
    return n;
  };
  const outgoing = async pc => {
    const all = pc ? [...(await pc.getStats()).values()].filter(s => s.kind === 'video') : [], sum = (type, key) => all.reduce((n, s) => n + (s.type === type ? s[key] ?? 0 : 0), 0);
    return { sent: sum('outbound-rtp', 'framesSent'), source: sum('media-source', 'frames'), limited: all.some(s => s.type === 'outbound-rtp' && s.qualityLimitationReason === 'bandwidth') };
  };
  setInterval(async () => {
    const c = call();
    if (!c) return;
    // showing their screen, they are in another window on purpose
    const track = c.screen ?? c.stream.getTracks().find(t => t.kind === 'video'), got = await frames(c.sub, 'inbound-rtp', 'framesDecoded');
    const out = await outgoing(c.pub);
    const m = look({ hidden: document.hidden && !c.screen && !sharing(), track, sent: out.sent, got,
      shown: remote.currentTime, mine: local.currentTime });
    own(!document.hidden && track?.readyState === 'live' && !track.muted);
    other(!document.hidden && got > gotBefore);
    gotBefore = got;
    if (m) send(m);
    const live = track?.readyState === 'live' && !track.muted && track.enabled;
    const broken = mend({ ...out, can: live && !document.hidden && !c.screen && !sharing() && c.pub?.connectionState === 'connected' });
    if (!broken) return;
    send({ type: 'mend', ...broken });
    c.mend(broken.how).catch(console.error);
  }, 1000);
}
