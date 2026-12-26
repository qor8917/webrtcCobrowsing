// Signaling socket + the 1:1 call through the Janus VideoRoom (kept separate from the screen-share connection).
export function connect({ room, role, onMessage }) {
  let ws, resume = false, chain = Promise.resolve();
  const queue = [];
  function open() {
    ws = new WebSocket(`wss://${location.host}/ws`);
    const mine = ws, join = () => mine.send(JSON.stringify({ type: 'join', room, role, ...(resume && { resume: true }) }));
    ws.onopen = () => {
      join();
      resume = true;
      queue.splice(0).forEach(s => ws.send(s));
    };
    // handlers are async (SDP/ICE); run them in arrival order
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      // not open yet, finished, or the server restarted and the agent isn't back: keep asking
      if (m.type === 'no-room') { resume = false; setTimeout(() => { if (mine === ws && ws.readyState === 1) join(); }, 3000); }
      chain = chain.then(() => onMessage(m)).catch(console.error);
    };
    ws.onclose = e => { if (e.code !== 4000) setTimeout(open, 1000); };
  }
  open();
  return {
    // for what is stale in a second: dropped, not queued, while the line is down or full
    sendNow(obj) { if (ws.readyState === 1 && !ws.bufferedAmount) ws.send(JSON.stringify(obj)); },
    send(obj) { const s = JSON.stringify(obj); ws.readyState === 1 ? ws.send(s) : queue.push(s); },
    close() { ws.onclose = null; ws.close(); }, // for good: no reconnect
    // hold incoming messages until `promise` settles (e.g. the camera permission prompt), so an early offer isn't lost
    hold(promise) { chain = chain.then(() => promise).catch(() => {}); },
  };
}

// Chrome blocks autoplay *with sound* until the user has touched the page (the camera prompt doesn't count).
// Then play muted so the face shows, and let `askTap` offer an unmute that runs inside the user's tap.
export async function playRemote(video, askTap) {
  try { await video.play(); return; } catch (e) { if (e.name !== 'NotAllowedError') return; }
  video.muted = true;
  await video.play().catch(() => {});
  askTap(async () => { video.muted = false; await video.play().catch(() => {}); });
}

// One button for every blocked player (the call and the shared browser): one tap unmutes them all.
const waitingUnmutes = [];
export function askTapToUnmute(unmute) {
  waitingUnmutes.push(unmute);
  if (document.querySelector('.cb-unmute')) return;
  const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'cb-unmute', textContent: '🔊 탭해서 소리 켜기' });
  btn.onclick = () => { btn.remove(); waitingUnmutes.splice(0).forEach(f => f()); };
  document.body.append(btn);
}

// Each call video is capped at 1Mbps (a ceiling: WebRTC's congestion control still goes lower on a bad link).
export const MAX_VIDEO_BPS = 1_000_000;
export const MAX_SCREEN_BPS = 2_500_000; // small writing has to stay readable
export async function capVideoBitrate(pc, bps = MAX_VIDEO_BPS) {
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'video') continue;
    const p = s.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    p.encodings.forEach(e => { e.maxBitrate = bps; });
    await s.setParameters(p).catch(e => console.warn('bitrate cap', e.message));
  }
}

// Off = disable the track: the call keeps flowing (silence, a black picture), no renegotiation. Returns true when on.
export function toggleTrack(stream, kind) {
  const t = stream.getTracks().find(t => t.kind === kind);
  t.enabled = !t.enabled;
  return t.enabled;
}

// No direct browser-to-browser link: each side sends its camera to Janus ("pub", send-only) and receives the
// other side's feed from Janus ("sub", receive-only). The server drives both through the VideoRoom plugin.
export async function startCall({ send, localVideo, remoteVideo, doc = globalThis.document }) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: 'user' } });
  localVideo.srcObject = stream;
  let offers = 0; // each offer has a number and its answer the same one: back from another app, two can be under way at once
  let pub = null, sub = null, facing = 'user', switching = false, closed = false, screen = null, onScreen;
  const newPc = target => {
    const pc = new RTCPeerConnection(); // Janus announces its own reachable address (nat_1_1_mapping): no STUN
    pc.onicecandidate = e => { if (pc === (target === 'pub' ? pub : sub)) send({ type: 'call-ice', target, candidate: e.candidate }); };
    return pc;
  };

  async function publish() {
    pub?.close();
    const me = pub = newPc('pub'), n = ++offers;
    me.onconnectionstatechange = () => {
      if (me.connectionState === 'failed') setTimeout(() => { if (pub === me && !closed) publish().catch(console.error); }, 1000);
    };
    stream.getTracks().map(t => t.kind === 'video' && screen ? screen : t).forEach(t => pub.addTransceiver(t, { direction: 'sendonly', streams: [stream] }));
    await me.setLocalDescription(await me.createOffer());
    await capVideoBitrate(me, screen ? MAX_SCREEN_BPS : undefined); // encodings exist only after setLocalDescription
    if (pub === me) send({ type: 'call-publish', n, jsep: { type: 'offer', sdp: me.localDescription.sdp } });
  }

  async function watch(offer) {
    sub?.close();
    sub = newPc('sub');
    const remote = new MediaStream();
    sub.ontrack = e => {
      remote.addTrack(e.track);
      if (remoteVideo.srcObject === remote) return; // fires once per track
      remoteVideo.srcObject = remote;
      remoteVideo.classList.add('live');
      playRemote(remoteVideo, askTapToUnmute);
    };
    await sub.setRemoteDescription(offer);
    await sub.setLocalDescription(await sub.createAnswer());
    send({ type: 'call-answer', jsep: { type: 'answer', sdp: sub.localDescription.sdp } });
  }

  // A phone takes the camera, and a little later the microphone, from a page in the background or for another app. They
  // do not always come back by themselves: the other side then keeps looking at a picture that stands still.
  const lost = t => t.readyState === 'ended' || t.muted;
  async function revive() {
    if (closed || switching || doc?.hidden) return;
    switching = true;
    try {
      for (const old of stream.getTracks().filter(lost)) {
        const { kind } = old;
        old.stop(); // many phones can't have it open twice
        const next = kind === 'video' ? await camera({ facingMode: facing }) : (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks()[0];
        if (closed) return next.stop();
        next.enabled = old.enabled; // off stays off
        stream.removeTrack(old);
        stream.addTrack(next);
        guard(next);
        if (kind === 'video' && screen) continue; // theirs again when the screen ends
        if (kind === 'video') localVideo.srcObject = stream;
        await pub?.getSenders().find(s => s.track?.kind === kind)?.replaceTrack(next);
      }
    } catch (e) {
      console.warn('camera back', e.message);
      if (e.name !== 'NotAllowedError') setTimeout(revive, 3000); // something else still has it
    } finally { switching = false; }
  }
  const guard = t => { t.onended = revive; }; // not called for our own stop()
  stream.getTracks().forEach(guard);
  // what does come back by itself needs a moment
  doc?.addEventListener?.('visibilitychange', () => {
    if (doc.hidden) return;
    for (const v of [localVideo, remoteVideo]) if (v.paused && v.srcObject) v.play().catch(() => {});
    setTimeout(revive, 1500);
  });

  const camera = async video => (await navigator.mediaDevices.getUserMedia({ video })).getTracks()[0];

  // Front <-> back, on the same connection: only the picture changes. True when it did.
  async function switchCamera() {
    if (switching) return false;
    switching = true;
    const old = stream.getTracks().find(t => t.kind === 'video'), to = facing === 'user' ? 'environment' : 'user';
    try {
      old.stop(); // many phones can't have both open
      let next, changed = true;
      try { next = await camera({ facingMode: { exact: to } }); }
      catch (e) { console.warn('camera', e.message); changed = false; next = await camera({ facingMode: facing }); }
      if (closed) { next.stop(); return false; }
      next.enabled = old.enabled; // off stays off
      stream.removeTrack(old);
      stream.addTrack(next);
      guard(next);
      localVideo.srcObject = stream;
      await pub?.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(next);
      if (changed) facing = to;
      return changed;
    } finally { switching = false; }
  }

  // Our own screen in place of the camera, on the same connection; the voice goes on. Only computers can: phone browsers have no
  // getDisplayMedia. False when the person thought better of it.
  async function showOut(track, bps) {
    await pub?.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(track);
    if (pub) await capVideoBitrate(pub, bps);
  }
  async function startScreen(changed) {
    let shown;
    try { shown = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 15 } }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }); }
    catch (e) { if (e.name === 'NotAllowedError') return false; throw e; }
    const [track] = shown.getTracks();
    if (closed) { track.stop(); return false; }
    screen = track;
    onScreen = changed;
    track.contentHint = 'detail'; // rather fewer pictures than blurred ones
    track.onended = stopScreen; // the browser's own stop button
    localVideo.srcObject = shown;
    await showOut(track, MAX_SCREEN_BPS);
    send({ type: 'screen', on: true });
    onScreen(true);
    return true;
  }
  async function stopScreen() {
    if (!screen) return;
    screen.stop();
    screen = null;
    localVideo.srcObject = stream;
    await showOut(stream.getTracks().find(t => t.kind === 'video'), MAX_VIDEO_BPS);
    send({ type: 'screen', on: false });
    onScreen(false);
    revive(); // the camera may have been lost meanwhile
  }

  return {
    stream,
    switchCamera,
    startScreen,
    stopScreen,
    get screen() { return screen; },
    get pub() { return pub; },
    get sub() { return sub; },
    close() { closed = true; screen?.stop(); stream.getTracks().forEach(t => t.stop()); pub?.close(); sub?.close(); },
    async onMessage(m) {
      // a socket-only reconnect keeps the media flowing: the server says we're still published
      if (m.type === 'joined' && screen) send({ type: 'screen', on: true }); // a restarted server does not know
      if (m.type === 'joined' && !m.published) return publish();
      if (m.type === 'call-pub-answer') return m.n === offers ? pub?.setRemoteDescription(m.jsep) : undefined;
      if (m.type === 'call-offer') return watch(m.jsep);
      if (m.type === 'peer-left') { sub?.close(); sub = null; remoteVideo.srcObject = null; remoteVideo.classList.remove('live'); }
    },
  };
}
