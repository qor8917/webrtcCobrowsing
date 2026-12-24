import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startDisplay, launchChrome } from '../chrome.js';
import { startCompositor } from '../compositor.js';
import { Tabs } from '../tabs.js';
import { skip as noGpu } from './gpu.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

export async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timeout');
    await new Promise(r => setTimeout(r, 25));
  }
}

function fixtureServer() {
  const server = http.createServer((req, res) => {
    const file = path.join(FIXTURES, new URL(req.url, 'http://x').pathname);
    if (!file.startsWith(FIXTURES)) { res.writeHead(404); return res.end(); }
    fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { 'content-type': 'text/html' }); res.end(data); });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

// In the GPU image the same tests run on the compositor, as the agent does there.
// One display + chrome + Tabs per test file (node --test runs files one at a time, see package.json).
// opts: the customer's identity for Tabs (ua, platform, langs, tz, uaData)
export async function setup({ dpr = 1, width = 360, height = 640, ...opts } = {}) {
  const { server, base } = await fixtureServer();
  const comp = noGpu ? null : await startCompositor({ width, height });
  const display = comp ? null : await startDisplay();
  const browser = await launchChrome({ dpr, ua: MOBILE_UA, wayland: comp?.display });
  const emitted = [];
  const startUrl = `${base}/page.html`;
  const tabs = await Tabs.create(browser, { width, height, ...opts, startUrl, emit: m => emitted.push(m) });
  const ctx = {
    base, startUrl, browser, tabs, emitted, viewport: { width, height },
    last: type => emitted.findLast(m => m.type === type),
    async centerOf(selector) {
      const r = await tabs.activePage().$eval(selector, e => {
        if (e.getBoundingClientRect().bottom > innerHeight || e.getBoundingClientRect().top < 0) e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
      return { x: r.x / ctx.viewport.width, y: r.y / ctx.viewport.height };
    },
    async tap(selector) {
      const { x, y } = await ctx.centerOf(selector);
      const p = { x: x * ctx.viewport.width, y: y * ctx.viewport.height, id: 0 };
      await tabs.activeCdp().send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
      await tabs.activeCdp().send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    async close() {
      await browser.close().catch(() => {});
      comp ? comp.stop() : display.kill();
      server.close();
    },
  };
  return ctx;
}

// One RGB pixel of the virtual screen, via the same x11grab path the stream uses.
export function pixel(x, y) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'x11grab', '-video_size', '2000x2000', '-i', ':99.0+0,0',
      '-frames:v', '1', '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    const chunks = [];
    p.stdout.on('data', c => chunks.push(c));
    p.on('error', reject);
    p.on('exit', code => (code === 0 ? resolve([...Buffer.concat(chunks)]) : reject(new Error('ffmpeg exit ' + code))));
  });
}
export const isRed = ([r, g, b]) => r > 200 && g < 60 && b < 60;
