import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { serveStatic } from './static.js';
import { Janus } from './janus.js';
import { createDocker } from './docker.js';
import { parseClientMessage } from './protocol.js';
import { createRooms } from './rooms.js';
import { randomBytes } from 'node:crypto';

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
const docker = createDocker();
await docker.removeAllBrowsers().catch(e => console.error('cleanup', e.message));
const rooms = createRooms({ janus, ctrlHandle: await janus.attach(), docker, makeToken: () => randomBytes(16).toString('hex') });

const httpsServer = https.createServer({
  key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
  cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem')),
}, serveStatic(WEB_DIR));
const wss = new WebSocketServer({ server: httpsServer, path: '/ws', maxPayload: 8 * 1024 * 1024 });

wss.on('connection', ws => {
  const send = o => ws.send(JSON.stringify(o));
  // 4000 tells the client it was replaced by a newer tab and must not auto-reconnect
  const conn = { send: s => ws.send(s), close: () => ws.close(4000, 'replaced') };
  // spike: temporary route to watch the static mountpoint 1, removed in Task 12
  let spikeHandle = null;
  async function spike(m) {
    if (m.type === 'spike-watch') {
      spikeHandle = await janus.attach();
      const { jsep } = await janus.message(spikeHandle, { request: 'watch', id: 1 });
      send({ type: 'share-offer', jsep });
    } else if (m.type === 'share-answer') await janus.message(spikeHandle, { request: 'start' }, m.jsep);
    else if (m.type === 'share-ice') await janus.trickle(spikeHandle, m.candidate);
  }
  // handlers are async (Janus round-trips); keep each socket's messages in arrival order
  let chain = Promise.resolve();
  ws.on('message', raw => { chain = chain.then(() => onMessage(raw)); });
  async function onMessage(raw) {
    try {
      let m = null; try { m = JSON.parse(raw); } catch {}
      if (m?.type === 'spike-watch' || (spikeHandle && !conn.room)) return await spike(m);
      const msg = parseClientMessage(raw, conn.role ?? null);
      if (msg) await rooms.onClientMessage(conn, msg);
    } catch (e) { console.error('client message', e.message); }
  }
  ws.on('close', () => {
    if (spikeHandle) janus.detach(spikeHandle).catch(() => {});
    rooms.onClientClose(conn).catch(e => console.error('client close', e.message));
  });
});

httpsServer.listen(HTTPS_PORT, () => console.log(`https on ${HTTPS_PORT}`));

// Browser containers connect here over the internal Docker network only (port not published).
const agentServer = http.createServer((req, res) => {
  if (req.url !== '/fixture.html') { res.writeHead(404); return res.end(); }
  fs.readFile('/app/fixture.html', (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }); res.end(data); });
});
const agentWss = new WebSocketServer({ server: agentServer, path: '/agent', maxPayload: 8 * 1024 * 1024 });
agentWss.on('connection', ws => {
  const conn = { send: s => ws.send(s), close: () => ws.close() };
  let chain = Promise.resolve();
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (typeof m?.type !== 'string') return;
    chain = chain.then(() => rooms.onAgentMessage(conn, m)).catch(e => console.error('agent message', e.message));
  });
  ws.on('close', () => { chain = chain.then(() => rooms.onAgentClose(conn)).catch(e => console.error('agent close', e.message)); });
});
agentServer.listen(3001, () => console.log('agent ws on 3001'));
