import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from './static.js';

const CERT_DIR = process.env.CERT_DIR ?? '/app/certs';
const WEB_DIR = process.env.WEB_DIR ?? '/app/web';
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);

const httpsServer = https.createServer({
  key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
  cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem')),
}, serveStatic(WEB_DIR));
httpsServer.listen(HTTPS_PORT, () => console.log(`https on ${HTTPS_PORT}`));
