import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { serveApp, serveStatic } from './static.js';
import { Janus } from './janus.js';
import { createDocker } from './docker.js';
import { attachClientSockets, attachAgentSockets } from './sockets.js';
import { createRooms } from './rooms.js';
import { createAuth } from './auth.js';
import { createGuard, originFor, gatewayIn, clientIp } from './guard.js';
import { createPool } from './pool.js';
import { createCerts } from './tls.js';
import { createAppPush } from './fcm.js';
import { appleAccount, createApplePush, pushToApps } from './apns.js';
import { createPhone } from './phone.js';
import { createPhoneApi, createPush } from './phone-http.js';
import { openPhotos } from './photos/setup.js';
import { createPhotoView } from './photos/view.js';
import { generateVAPIDKeys } from 'web-push';
import { randomBytes } from 'node:crypto';

const CERT_DIR = process.env.CERT_DIR ?? '/app/certs';
const WEB_DIR = process.env.WEB_DIR ?? '/app/web';
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);
const DATA_DIR = process.env.DATA_DIR ?? '/app/data'; // who can call whom: kept when the server is rebuilt
const JANUS_URL = process.env.JANUS_URL ?? 'ws://janus:8188';

if (process.env.AGENT_PASSWORD.length < 12) console.warn('AGENT_PASSWORD is short: fine on a private network, set a long one before opening this to the internet');

async function connectJanus() {
  for (let i = 0; ; i++) {
    try { const j = new Janus(JANUS_URL, { apiSecret: process.env.JANUS_SECRET, addresses: [process.env.HOST_IP, process.env.TAILSCALE_IP].filter(Boolean) }); await j.connect(); return j; }
    catch (e) { if (i >= 29) throw e; await new Promise(r => setTimeout(r, 1000)); }
  }
}
const janus = await connectJanus();
console.log('janus session', janus.sessionId);
const docker = createDocker();
await docker.removeAllBrowsers().catch(e => console.error('cleanup', e.message));
const pool = createPool({ docker, makeToken: () => randomBytes(16).toString('hex'), size: Number(process.env.POOL_SIZE ?? 2),
  startTimeoutMs: 60 * 1000, maxAgeMs: 30 * 60 * 1000 });
// maxShares: GeForce drivers cap concurrent NVENC sessions; waiting containers don't encode, so they don't count
const photoView = createPhotoView(); // empty until the photos are open, below
const rooms = createRooms({ janus, ctrlHandle: await janus.attach(), docker, pool, shareTimeoutMs: 15000, maxShares: 3, photos: photoView });

// push services know this server by its key: with a new one every phone would have to turn on calls again
const vapidFile = path.join(DATA_DIR, 'vapid.json');
if (!fs.existsSync(vapidFile)) fs.writeFileSync(vapidFile, JSON.stringify(generateVAPIDKeys()), { mode: 0o600 });
const vapid = JSON.parse(fs.readFileSync(vapidFile));
// the key file from Firebase, under whatever name it came; without it our app only rings while it is open
const account = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f))); } catch { return null; } }).find(a => a?.type === 'service_account');
const apple = appleAccount(fs.readdirSync(DATA_DIR), f => fs.readFileSync(path.join(DATA_DIR, f), 'utf8'), process.env.APNS_TEAM_ID);
const toApps = pushToApps(account && createAppPush(account), apple && createApplePush(apple));
console.log('firebase', account ? 'on' : 'off', 'apple', apple ? 'on' : 'off');
const phone = createPhone({ file: path.join(DATA_DIR, 'phone.json'), secret: process.env.SESSION_SECRET, push: createPush(vapid), pushApp: toApps.push, reaches: toApps.reaches, occupied: rooms.occupied, isOpen: rooms.isOpen, isOngoing: rooms.isOngoing, isOver: rooms.isOver, hangUp: rooms.hangUp });
const front = { gateway: gatewayIn(fs.readFileSync('/proc/net/route', 'utf8')), publicUrl: process.env.PUBLIC_URL && new URL(process.env.PUBLIC_URL).origin };
const auth = createAuth({ password: process.env.AGENT_PASSWORD, secret: process.env.SESSION_SECRET, known: h => Boolean(phone.who('agent', h)), personal: phone.login,
  guard: createGuard({ file: path.join(DATA_DIR, 'logins.json') }), front });
const certs = createCerts(CERT_DIR);
const originOf = req => originFor(req, front, certs.name() ? `https://${certs.name()}:${HTTPS_PORT}` : null);

// the family's cat photos, for the one agent named; nobody in a call: the model may use the graphics card
const photos = await openPhotos({ owner: process.env.PHOTO_OWNER, dir: process.env.PHOTO_DIR || '/app/photos',
  url: process.env.PHOTO_AI_URL || 'http://photo-ai:11434', model: process.env.PHOTO_MODEL || 'qwen3-vl:8b-instruct-q4_K_M',
  who: h => phone.who('agent', h), busy: () => rooms.inCall(), view: photoView,
  mayView: (room, cookie, id) => rooms.mayView(room, auth.guestOf(cookie), id), page: path.join(WEB_DIR, 'photos.html') });
const phoneApi = createPhoneApi({ phone, isAgent: auth.isAgent, publicKey: vapid.publicKey, origin: originOf, photos: photos.owns });
// without a handler Node, first in its container, ignores the stop and is killed ten seconds later
if (photos.stop) for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { try { photos.stop(); } finally { process.exit(0); } });

const app = serveApp(path.join(DATA_DIR, 'cobrowse.apk'), { ipOf: req => clientIp(req, front) });
const httpsServer = https.createServer(certs.options, (statik => async (req, res) => {
  // page loads only (not every asset): enough to see whether a phone reaches the server
  if (/\.html|\/$/.test(req.url.split('?')[0])) console.log('page', req.url.replace(/code=\w+/, 'code=…'), originOf(req) === front.publicUrl ? 'public' : 'tailnet/LAN', req.headers['user-agent']?.slice(0, 300));
  if (app(req, res)) return console.log('app asked for by', req.headers['user-agent']?.slice(0, 120));
  try { if (!await photos.handle(req, res) && !await phoneApi(req, res) && !await auth.gate(req, res)) statik(req, res); }
  catch (e) { console.error('request', e.message); res.destroy(); } // e.g. gone in the middle of a login
})(serveStatic(WEB_DIR)));
attachClientSockets(httpsServer, rooms, { isAgent: auth.isAgent, guestOf: auth.guestOf, isOwner: photos.owns });

httpsServer.listen(HTTPS_PORT, () => console.log(`https on ${HTTPS_PORT}`));

const agentServer = http.createServer((req, res) => {
  if (req.url !== '/fixture.html') { res.writeHead(404); return res.end(); }
  fs.readFile('/app/fixture.html', (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }); res.end(data); });
});
attachAgentSockets(agentServer, rooms);
agentServer.listen(3001, () => { console.log('agent ws on 3001'); pool.fill(); });
