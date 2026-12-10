import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { serveStatic } from './static.js';
import { Janus } from './janus.js';

const CERT_DIR = process.env.CERT_DIR ?? '/app/certs';
const WEB_DIR = process.env.WEB_DIR ?? '/app/web';
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);
const JANUS_URL = process.env.JANUS_URL ?? 'ws://janus:8188';

async function connectJanus() {
  for (let i = 0; ; i++) {
    try { const j = new Janus(JANUS_URL); await j.connect(); return j; }
    catch (e) { if (i >= 29) throw e; await new Promise(r => setTimeout(r, 1000)); }
  }
}
const janus = await connectJanus();
console.log('janus session', janus.sessionId);

const httpsServer = https.createServer({
  key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
  cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem')),
}, serveStatic(WEB_DIR));
const wss = new WebSocketServer({ server: httpsServer, path: '/ws', maxPayload: 8 * 1024 * 1024 });

wss.on('connection', ws => {
  const send = o => ws.send(JSON.stringify(o));
  // spike: temporary route to watch the static mountpoint 1, removed in Task 12
  let spikeHandle = null;
  ws.on('message', async raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    try {
      if (m.type === 'spike-watch') {
        spikeHandle = await janus.attach();
        const { jsep } = await janus.message(spikeHandle, { request: 'watch', id: 1 });
        send({ type: 'share-offer', jsep });
      } else if (m.type === 'share-answer' && spikeHandle) {
        await janus.message(spikeHandle, { request: 'start' }, m.jsep);
      } else if (m.type === 'share-ice' && spikeHandle) {
        await janus.trickle(spikeHandle, m.candidate);
      }
    } catch (e) { console.error('spike', e.message); }
  });
  ws.on('close', () => { if (spikeHandle) janus.detach(spikeHandle).catch(() => {}); });
});

httpsServer.listen(HTTPS_PORT, () => console.log(`https on ${HTTPS_PORT}`));
