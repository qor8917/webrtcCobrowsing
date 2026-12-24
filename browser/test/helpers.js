import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../chrome.js';
import { startCompositor } from '../compositor.js';
import { handleInput } from '../input.js';
import { Tabs } from '../tabs.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
export const wait = ms => new Promise(r => setTimeout(r, ms));

export async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timeout: ' + fn);
    await wait(25);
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

// One screen + Chrome + Tabs per test file (node --test runs files one at a time, see package.json).
// opts: the customer's identity for Tabs (ua, platform, langs, tz, uaData)
// The default is a 390px wide phone: Chrome's smallest window, with the pages zoomed (compositor.js screenSize).
export async function setup({ width = 500, height = 860, zoom = 500 / 390, ...opts } = {}) {
  const { server, base } = await fixtureServer();
  const screen = await startCompositor({ width, height });
  const browser = await launchChrome({ ua: MOBILE_UA, wayland: screen.display });
  const emitted = [];
  const startUrl = `${base}/page.html`;
  const tabs = await Tabs.create(browser, { width, height, zoom, ...opts, startUrl, emit: m => emitted.push(m) });
  await wait(600); // Chrome drops input in its window's first moments; people only see the picture later
  const input = m => handleInput(tabs, screen, m);
  const at = (x, y) => ({ x: x / width, y: y / height });
  const ctx = {
    screen, base, startUrl, browser, tabs, emitted, input, width, height,
    page: () => tabs.activePage(),
    urls: () => [...tabs.entries.values()].map(e => e.page.url()),
    last: type => emitted.findLast(m => m.type === type),
    // the middle of an element, as a fraction of the screen (the page sits below Chrome's bars)
    async centerOf(selector) {
      const r = await tabs.activePage().$eval(selector, e => {
        if (e.getBoundingClientRect().bottom > innerHeight || e.getBoundingClientRect().top < 0) e.scrollIntoView({ block: 'center' });
        const b = e.getBoundingClientRect();
        const v = visualViewport, px = v.scale * devicePixelRatio; // page px -> screen px
        return { x: (b.x + b.width / 2) * px, y: (b.y + b.height / 2 - v.height) * px };
      });
      return at(r.x, height + r.y);
    },
    async tapAt(p) { await input({ type: 'touch', phase: 'start', points: [{ ...p, id: 0 }] }); await wait(30); await input({ type: 'touch', phase: 'end', points: [] }); },
    // as a person does: the mouse travels to the point first
    async clickAt(p) { for (let i = 5; i >= 0; i--) { await input({ type: 'mouse', phase: 'move', x: p.x, y: Math.max(0, p.y - i * 0.01) }); await wait(16); } await input({ type: 'mouse', phase: 'down', ...p, clicks: 1 }); await wait(30); await input({ type: 'mouse', phase: 'up', ...p, clicks: 1 }); },
    tap: async selector => ctx.tapAt(await ctx.centerOf(selector)),
    click: async selector => ctx.clickAt(await ctx.centerOf(selector)),
    px: (x, y) => ctx.clickAt(at(x, y)), // a click at screen pixels: Chrome's own UI
    key: (key, code = key, mods = 0) => input({ type: 'key', key, code, mods }),
    text: value => input({ type: 'text', value, selStart: value.length, selEnd: value.length }),
    async close() { await browser.close().catch(() => {}); screen.stop(); server.closeAllConnections(); server.close(); },
  };
  return ctx;
}
