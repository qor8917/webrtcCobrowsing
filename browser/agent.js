import WebSocket from 'ws';
import { startDisplay, startAudio, launchChrome } from './chrome.js';
import { Tabs } from './tabs.js';
import { startStream, audioArgs } from './stream.js';
import { startCompositor } from './compositor.js';
import { handleInput } from './input.js';
import { attachNatives } from './natives.js';

// A warm-pool container: boot Chrome on a blank page, report in, answer health checks, and wait for a share to
// `claim` it with the customer's size, UA and RTP port. One claim per container; the server removes it afterwards.
const env = process.env;
// 1x whatever the phone's dpr: 2x looked sharper but doubled the pixels Chrome draws and ffmpeg encodes.
// At 1x any allowed device (max 2000px, server/protocol.js) fits chrome.js's 2000x2000 Xvfb.
const DPR = 1;
// The chrome-gpu image: the compositor is Chrome's screen and the video encoder in one (compositor.js).
// Its output scale is 1, so it relies on DPR = 1; the size is a placeholder until a share claims the container.
const comp = env.GPU_PIPELINE === '1' ? await startCompositor({ width: 390, height: 668 }) : null;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

if (!comp) await startDisplay();
await startAudio();
const browser = await launchChrome({ dpr: DPR, wayland: comp?.display });
// a crashed Chrome would leave a frozen share; exiting closes the WS and the server drops or fails this container
browser.on('disconnected', () => process.exit(1));
const [blank] = await browser.pages();
const ws = new WebSocket(env.AGENT_WS);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const emit = m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
ws.on('close', () => process.exit(0));

let tabs, natives, stream;
const routes = {
  // the renderer must still run JS, not just the process be alive: a hung Chrome misses the reply
  health: async () => { await withTimeout(blank.evaluate('1'), 2000); emit({ type: 'health-ok' }); },
  claim: async m => {
    delete routes.claim;
    comp?.resize(m.w, m.h);
    tabs = await Tabs.create(browser, { width: m.w, height: m.h, ua: m.ua, platform: m.platform, langs: m.langs, tz: m.tz, uaData: m.uaData, startUrl: env.START_URL, emit });
    natives = attachNatives(tabs, emit);
    if (comp) comp.start({ host: env.JANUS_HOST, port: m.rtpPort });
    else stream = startStream({ width: m.w, height: m.h, dpr: DPR, host: env.JANUS_HOST, port: m.rtpPort });
    startStream({ host: env.JANUS_HOST, port: m.audioPort }, { args: audioArgs }); // lives as long as the container
    Object.assign(routes, shareRoutes);
    emit({ type: 'ready' });
  },
};
const shareRoutes = {
  tab: m => (m.action === 'new' ? tabs.newTab() : m.action === 'close' ? tabs.close(m.id) : tabs.activate(m.id)),
  nav: m => (m.action === 'go' ? tabs.go(m.url ?? '') : tabs[m.action]()),
  resize: async m => { await tabs.setViewport(m.w, m.h); comp ? comp.resize(m.w, m.h) : stream.restart(m.w, m.h); },
  resync: () => tabs.resync(),
  touch: m => handleInput(tabs.activeCdp(), m, tabs),
  wheel: m => handleInput(tabs.activeCdp(), m, tabs),
  mouse: m => handleInput(tabs.activeCdp(), m, tabs),
  key: m => handleInput(tabs.activeCdp(), m, tabs),
  text: m => handleInput(tabs.activeCdp(), m, tabs),
  'dialog-reply': m => natives.dialogReply(m),
  'pick-reply': m => natives.pickReply(m),
  'file-reply': m => natives.fileReply(m),
  'geo-reply': m => natives.geoReply(m),
};

ws.on('message', async raw => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  if (m.type === 'touch') console.log('touch', m.from, m.phase, JSON.stringify(m.points.map(p => p.id)), m.t); // shortcut: temporary iPad touch debug, remove after
  try { await routes[m.type]?.(m); } catch (e) { console.error(m.type, e.message); }
});
emit({ type: 'pool-ready', token: env.TOKEN });
