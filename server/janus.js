import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

// Minimal Janus WebSocket API client: one session, many handles.
export class Janus {
  constructor(url, { keepaliveMs = 25000, apiSecret } = {}) {
    this.url = url;
    this.apiSecret = apiSecret;
    this.keepaliveMs = keepaliveMs;
    this.pending = new Map();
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
    return { data, jsep: r.jsep };
  }

  async trickle(handleId, candidate) {
    await this.#send({ janus: 'trickle', handle_id: handleId, candidate: candidate ?? { completed: true } });
  }

  async detach(handleId) {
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
    if (!p) return;
    // plugin messages answer "ack" first and the real result later as "event"; keepalive/trickle end at "ack"
    if (m.janus === 'ack' && p.kind === 'message') return;
    this.pending.delete(m.transaction);
    if (m.janus === 'error') p.reject(new Error(`janus error ${m.error?.code}: ${m.error?.reason}`));
    else p.resolve(m);
  }
}

export function mountpointBody(id, port) {
  return {
    request: 'create', type: 'rtp', id, description: `cobrowse-${id}`, permanent: false,
    media: [{ type: 'video', mid: 'v', port, pt: 96, codec: 'h264',
              fmtp: 'profile-level-id=42e028;packetization-mode=1' }],
  };
}
