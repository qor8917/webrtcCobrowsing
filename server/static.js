import fs from 'node:fs';
import path from 'node:path';
import { net } from './guard.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

// pages for one person, sent by their own handler after it has seen who asks (photos/http.js)
const HELD_BACK = ['photos.html'];

export function serveStatic(rootDir) {
  const root = path.resolve(rootDir);
  const held = new Set(HELD_BACK.map(f => path.join(root, f)));
  return (req, res) => {
    const notFound = () => { res.writeHead(404); res.end('not found'); };
    if (req.method !== 'GET') return notFound();
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return notFound(); }
    // URL() already collapses "/../", but encoded separators survive it, so re-check after resolving
    const file = path.resolve(root, '.' + (rel === '/' ? '/index.html' : rel));
    if (!file.startsWith(root + path.sep) || held.has(file)) return notFound();
    fs.readFile(file, (err, data) => {
      if (err) return notFound();
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    });
  };
}

// The Android app, to be installed from a phone's browser: data/cobrowse.apk, put there after each build. True when it was asked for.
// Anyone may have it, but it is big and our line is a home's, which the calls need: so many an hour each, so many at once.
const EACH = 10, AT_ONCE = 4, HOUR = 3600e3, IDLE_MS = 60_000;
export function serveApp(file, { ipOf = () => '', now = Date.now } = {}) {
  const got = new Map(); // address -> when
  let open = 0;
  const no = (res, status, after, text) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': after }); res.end(text); };
  return (req, res) => {
    if (req.url.split('?')[0] !== '/cobrowse.apk' || !['GET', 'HEAD'].includes(req.method)) return false;
    fs.stat(file, (err, stat) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      const head = { 'content-type': 'application/vnd.android.package-archive', 'content-length': stat.size, 'content-disposition': 'attachment; filename="cobrowse.apk"', 'cache-control': 'no-cache' };
      if (req.method === 'HEAD') { res.writeHead(200, head); return res.end(); }
      for (const [k, v] of got) if (now() - v.at(-1) >= HOUR) got.delete(k);
      const ip = net(ipOf(req)), mine = (got.get(ip) ?? []).filter(t => now() - t < HOUR);
      if (mine.length >= EACH) return no(res, 429, Math.ceil((mine[0] + HOUR - now()) / 1000), '너무 여러 번 받았어요. 1시간 뒤에 다시 받아 주세요.');
      if (open >= AT_ONCE) return no(res, 503, 60, '지금 여러 사람이 받고 있어요. 1분 뒤에 다시 받아 주세요.');
      got.set(ip, [...mine, now()]);
      open++;
      res.on('close', () => { open--; });
      res.setTimeout(IDLE_MS, () => res.destroy()); // one that stands still keeps nobody else out
      res.writeHead(200, head);
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res); // 50 MB: not all in memory
    });
    return true;
  };
}
