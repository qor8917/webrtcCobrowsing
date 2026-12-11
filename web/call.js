// Signaling socket + the 1:1 P2P call (kept separate from the screen-share connection).
export function connect({ room, role, onMessage }) {
  let ws, resume = false, chain = Promise.resolve();
  const queue = [];
  function open() {
    ws = new WebSocket(`wss://${location.host}/ws`);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', room, role, ...(resume && { resume: true }) }));
      resume = true;
      queue.splice(0).forEach(s => ws.send(s));
    };
    // handlers are async (SDP/ICE); run them in arrival order
    ws.onmessage = e => { const m = JSON.parse(e.data); chain = chain.then(() => onMessage(m)).catch(console.error); };
    ws.onclose = e => { if (e.code !== 4000) setTimeout(open, 1000); };
  }
  open();
  return {
    send(obj) { const s = JSON.stringify(obj); ws.readyState === 1 ? ws.send(s) : queue.push(s); },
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

function askTapToUnmute(unmute) {
  if (document.querySelector('.cb-unmute')) return;
  const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'cb-unmute', textContent: '🔊 탭해서 소리 켜기' });
  btn.onclick = () => { btn.remove(); unmute(); };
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

// Mute = disable the track: the call keeps flowing (silence), no renegotiation. Returns true when the mic is on.
export function toggleMic(stream) {
  const [t] = stream.getAudioTracks();
  t.enabled = !t.enabled;
  return t.enabled;
}

export async function startCall({ send, role, localVideo, remoteVideo }) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: 'user' } });
  localVideo.srcObject = stream;
  let pc = null;
  const live = () => pc && !['failed', 'closed'].includes(pc.connectionState);

  function newPc() {
    pc?.close();
    pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    stream.getTracks().forEach(t => pc.addTrack(t, stream));
    pc.onicecandidate = e => send({ type: 'p2p', data: { candidate: e.candidate } });
    pc.ontrack = e => {
      if (remoteVideo.srcObject === e.streams[0]) return; // fires once per track
      remoteVideo.srcObject = e.streams[0];
      playRemote(remoteVideo, askTapToUnmute);
    };
    return pc;
  }
  async function offer() {
    const p = newPc();
    await p.setLocalDescription(await p.createOffer());
    await capVideoBitrate(p); // encodings exist only after setLocalDescription
    send({ type: 'p2p', data: { sdp: p.localDescription } });
  }

  return {
    stream,
    async onMessage(m) {
      if (role === 'agent' && m.type === 'peer-joined') return offer();
      // after a socket-only reconnect the call is still up: don't restart it
      if (role === 'agent' && m.type === 'joined' && m.peerPresent && !live()) return offer();
      if (m.type !== 'p2p') return;
      const { sdp, candidate } = m.data;
      if (sdp?.type === 'offer') {
        const p = newPc();
        await p.setRemoteDescription(sdp);
        await p.setLocalDescription(await p.createAnswer());
        await capVideoBitrate(p);
        send({ type: 'p2p', data: { sdp: p.localDescription } });
      } else if (sdp?.type === 'answer') await pc?.setRemoteDescription(sdp);
      else if (candidate !== undefined && pc) await pc.addIceCandidate(candidate ?? undefined).catch(() => {});
    },
  };
}
