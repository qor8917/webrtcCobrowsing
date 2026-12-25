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
export async function capVideoBitrate(pc) {
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'video') continue;
    const p = s.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    p.encodings.forEach(e => { e.maxBitrate = MAX_VIDEO_BPS; });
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
export async function startCall({ send, localVideo, remoteVideo }) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: 'user' } });
  localVideo.srcObject = stream;
  let pub = null, sub = null, facing = 'user', switching = false, closed = false;
  const newPc = target => {
    const pc = new RTCPeerConnection(); // Janus announces its own reachable address (nat_1_1_mapping): no STUN
    pc.onicecandidate = e => send({ type: 'call-ice', target, candidate: e.candidate });
    return pc;
  };

  async function publish() {
    pub?.close();
    pub = newPc('pub');
    stream.getTracks().forEach(t => pub.addTransceiver(t, { direction: 'sendonly', streams: [stream] }));
    await pub.setLocalDescription(await pub.createOffer());
    await capVideoBitrate(pub); // encodings exist only after setLocalDescription
    send({ type: 'call-publish', jsep: { type: 'offer', sdp: pub.localDescription.sdp } });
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
      localVideo.srcObject = stream;
      await pub?.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(next);
      if (changed) facing = to;
      return changed;
    } finally { switching = false; }
  }

  return {
    stream,
    switchCamera,
    get sub() { return sub; },
    close() { closed = true; stream.getTracks().forEach(t => t.stop()); pub?.close(); sub?.close(); },
    async onMessage(m) {
      // a socket-only reconnect keeps the media flowing: the server says we're still published
      if (m.type === 'joined' && !m.published) return publish();
      if (m.type === 'call-pub-answer') return pub?.setRemoteDescription(m.jsep);
      if (m.type === 'call-offer') return watch(m.jsep);
      if (m.type === 'peer-left') { sub?.close(); sub = null; remoteVideo.srcObject = null; remoteVideo.classList.remove('live'); }
    },
  };
}
