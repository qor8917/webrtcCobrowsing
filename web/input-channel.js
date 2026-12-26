// What people do on the shared screen (touch, mouse, wheel, keys, text) goes over a data channel straight to Janus on
// the server's PC, not over the signaling websocket. A connection of its own: on the camera's, the other side would
// receive what is typed, and someone without a camera could not touch anything.
import { RTC } from './lib.js';
const RETRY_MS = 1000;

export function createInputChannel({ send, Pc = globalThis.RTCPeerConnection }) {
  let pc = null, ch = null, n = 0, offers = 0; // offers: see call.js

  function close() { pc?.close(); pc = ch = null; }

  async function open() {
    close();
    const me = pc = new Pc(RTC);
    n = 0;
    const offer = ++offers;
    ch = me.createDataChannel('input'); // in order, nothing lost: a missing "finger up" would leave Chrome pressing
    me.onicecandidate = e => { if (pc === me) send({ type: 'call-ice', target: 'input', candidate: e.candidate }); };
    me.onconnectionstatechange = () => {
      if (me.connectionState === 'failed') setTimeout(() => { if (pc === me) open().catch(console.error); }, RETRY_MS);
    };
    await me.setLocalDescription(await me.createOffer());
    if (pc === me) send({ type: 'input-publish', n: offer, jsep: { type: 'offer', sdp: me.localDescription.sdp } });
  }

  return {
    close,
    // n: the server notices if one went missing between Janus and itself
    send(msg) { if (ch?.readyState === 'open') ch.send(JSON.stringify({ n: n++, ...msg })); },
    async onMessage(m) {
      // also after a websocket-only reconnect: the phone may have changed networks, and this connection with it
      if (m.type === 'joined') return open();
      if (m.type === 'input-answer') return m.n === offers ? pc?.setRemoteDescription(m.jsep) : undefined;
    },
  };
}
