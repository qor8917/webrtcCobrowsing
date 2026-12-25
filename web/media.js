// Says in the server's log why a picture stands still: only this page knows whether the phone took the camera, the
// person left for another app, or the frames stopped on the way. Sent when something changes, at most once a second.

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

export function startMediaWatch({ send, call }) {
  const look = createWatch();
  const frames = async (pc, type, key) => {
    let n = 0;
    if (pc) for (const s of (await pc.getStats()).values()) if (s.type === type && s.kind === 'video') n += s[key] ?? 0;
    return n;
  };
  setInterval(async () => {
    const c = call();
    if (!c) return;
    const m = look({ hidden: document.hidden, track: c.stream.getTracks().find(t => t.kind === 'video'),
      sent: await frames(c.pub, 'outbound-rtp', 'framesSent'), got: await frames(c.sub, 'inbound-rtp', 'framesDecoded'),
      shown: document.getElementById('remote').currentTime, mine: document.getElementById('local').currentTime });
    if (m) send(m);
  }, 1000);
}
