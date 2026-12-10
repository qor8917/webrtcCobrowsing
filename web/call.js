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
    pc.ontrack = e => { remoteVideo.srcObject = e.streams[0]; };
    return pc;
  }
  async function offer() {
    const p = newPc();
    await p.setLocalDescription(await p.createOffer());
    send({ type: 'p2p', data: { sdp: p.localDescription } });
  }

  return {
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
        send({ type: 'p2p', data: { sdp: p.localDescription } });
      } else if (sdp?.type === 'answer') await pc?.setRemoteDescription(sdp);
      else if (candidate !== undefined && pc) await pc.addIceCandidate(candidate ?? undefined).catch(() => {});
    },
  };
}
