import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// Janus runs in a container and knows only its address in there, and the one the internet sees (STUN). Phones on the LAN and
// the tailnet reach this PC at `addresses`, on the same port (docker-compose.yml publishes them one to one). Janus' own
// nat_1_1_mapping would do this, but then it also gives the internet address with the inside port, where nobody answers.
export function withAddresses(sdp, addresses) {
  if (!addresses.length) return sdp;
  return sdp.replace(/^a=candidate:(\d+) (\d+) udp (\d+) (\S+) (\d+) typ (host|srflx).*$/gm, (line, id, part, rank, ip, port, type) => (type === 'srflx'
    ? `a=candidate:${id} ${part} udp ${rank} ${ip} ${port} typ srflx raddr 0.0.0.0 rport 0`
    : addresses.map((a, i) => `a=candidate:${id}${i + 1} ${part} udp ${rank - i} ${a} ${port} typ host`).join('\r\n')));
}

// Minimal Janus WebSocket API client: one session, many handles.
export class Janus {
  constructor(url, { keepaliveMs = 25000, apiSecret, addresses = [] } = {}) {
    this.addresses = addresses;
    this.url = url;
    this.apiSecret = apiSecret;
    this.keepaliveMs = keepaliveMs;
    this.pending = new Map();
    this.listeners = new Map(); // handle id -> fn for events Janus sends on its own (webrtcup, hangup, ...)
    this.sessionId = null;
  }

  async connect() {
    this.ws = new WebSocket(this.url, 'janus-protocol');
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', raw => this.#onMessage(JSON.parse(raw)));
    this.ws.on('close', () => {
      clearInterval(this.timer);
      for (const p of this.pending.values()) p.reject(new Error('janus connection closed'));
      this.pending.clear();
    });
    const r = await this.#send({ janus: 'create' });
    this.sessionId = r.data.id;
    this.timer = setInterval(() => this.#send({ janus: 'keepalive' }).catch(() => {}), this.keepaliveMs);
  }

  async attach(plugin = 'janus.plugin.streaming') {
    return (await this.#send({ janus: 'attach', plugin })).data.id;
  }

  async message(handleId, body, jsep) {
    const r = await this.#send({ janus: 'message', handle_id: handleId, body, ...(jsep && { jsep }) });
    const data = r.plugindata?.data;
    if (data?.error_code) throw new Error(`janus plugin error ${data.error_code}: ${data.error}`);
    return { data, jsep: r.jsep && { ...r.jsep, sdp: withAddresses(r.jsep.sdp, this.addresses) } };
  }

  async trickle(handleId, candidate) {
    await this.#send({ janus: 'trickle', handle_id: handleId, candidate: candidate ?? { completed: true } });
  }

  on(handleId, fn) { this.listeners.set(handleId, fn); }

  async detach(handleId) {
    this.listeners.delete(handleId);
    await this.#send({ janus: 'detach', handle_id: handleId });
  }

  close() {
    clearInterval(this.timer);
    this.ws?.close();
  }

  #send(msg) {
    const transaction = randomUUID();
    const full = { ...msg, transaction, ...(this.sessionId && { session_id: this.sessionId }),
                   ...(this.apiSecret && { apisecret: this.apiSecret }) };
    return new Promise((resolve, reject) => {
      this.pending.set(transaction, { resolve, reject, kind: msg.janus });
      this.ws.send(JSON.stringify(full), err => {
        if (err) { this.pending.delete(transaction); reject(err); }
      });
    });
  }

  #onMessage(m) {
    const p = this.pending.get(m.transaction);
    if (!p) return this.listeners.get(m.sender)?.(m);
    // plugin messages answer "ack" first and the real result later as "event"; keepalive/trickle end at "ack"
    if (m.janus === 'ack' && p.kind === 'message') return;
    this.pending.delete(m.transaction);
    if (m.janus === 'error') p.reject(new Error(`janus error ${m.error?.code}: ${m.error?.reason}`));
    else p.resolve(m);
  }
}

// A share owns 4 ports from its (video) port p: video p, its RTCP p+1, audio p+2, its RTCP p+3.
// ffmpeg always sends RTCP to RTP+1, so it lands in the share's own block, never on another share's RTP port.
export const audioPort = port => port + 2;

// Separate streams (msid): a browser plays one stream's sound and picture in step, and on an uneven network it holds the
// sound back more and more, the picture with it (measured: 16ms at first, 190ms after 40s; apart 15ms throughout).
export function mountpointBody(id, port) {
  return {
    request: 'create', type: 'rtp', id, description: `cobrowse-${id}`, permanent: false,
    media: [{ type: 'video', mid: 'v', port, pt: 96, codec: 'h264',
              fmtp: 'profile-level-id=42e028;packetization-mode=1', msid: 'screen v' },
            { type: 'audio', mid: 'a', port: audioPort(port), pt: 111, codec: 'opus', fmtp: 'stereo=1;sprop-stereo=1', msid: 'sound a' }],
  };
}
