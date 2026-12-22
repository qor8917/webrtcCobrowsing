import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from './static.js';
import { Janus } from './janus.js';
import { createDocker } from './docker.js';
import { attachClientSockets, attachAgentSockets } from './sockets.js';
import { createRooms } from './rooms.js';
import { createPool } from './pool.js';
import { randomBytes } from 'node:crypto';
import { TARGETS, resolveTarget } from './targets.js';

const CERT_DIR = process.env.CERT_DIR ?? '/app/certs';
const WEB_DIR = process.env.WEB_DIR ?? '/app/web';
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);
const JANUS_URL = process.env.JANUS_URL ?? 'ws://janus:8188';
const TARGET = resolveTarget(process.env.SHARE_TARGET);
const T = TARGETS[TARGET];
console.log('share target', TARGET);

async function connectJanus() {
  for (let i = 0; ; i++) {
    try { const j = new Janus(JANUS_URL, { apiSecret: process.env.JANUS_SECRET }); await j.connect(); return j; }
    catch (e) { if (i >= 29) throw e; await new Promise(r => setTimeout(r, 1000)); }
  }
}
const janus = await connectJanus();
console.log('janus session', janus.sessionId);
const docker = createDocker({ target: TARGET });
await docker.removeAllBrowsers().catch(e => console.error('cleanup', e.message));
const pool = createPool({ docker, makeToken: () => randomBytes(16).toString('hex'), size: Number(process.env.POOL_SIZE ?? T.poolSize),
  startTimeoutMs: T.startTimeoutMs, maxAgeMs: T.maxAgeMs, maxContainers: T.maxContainers });
const rooms = createRooms({ janus, ctrlHandle: await janus.attach(), docker, pool, target: TARGET,
  shareTimeoutMs: T.shareTimeoutMs, maxShares: T.maxShares });

const httpsServer = https.createServer({
  key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
  cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem')),
}, (statik => (req, res) => {
  // page loads only (not every asset): enough to see whether a phone reaches the server
  if (/\.html|\/$/.test(req.url.split('?')[0])) console.log('page', req.url, req.headers['user-agent']?.slice(0, 80));
  statik(req, res);
})(serveStatic(WEB_DIR)));
attachClientSockets(httpsServer, rooms);

httpsServer.listen(HTTPS_PORT, () => console.log(`https on ${HTTPS_PORT}`));

const agentServer = http.createServer((req, res) => {
  if (req.url !== '/fixture.html') { res.writeHead(404); return res.end(); }
  fs.readFile('/app/fixture.html', (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }); res.end(data); });
});
attachAgentSockets(agentServer, rooms);
agentServer.listen(3001, () => { console.log('agent ws on 3001'); pool.fill(); });
