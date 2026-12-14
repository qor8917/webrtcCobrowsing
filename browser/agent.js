import WebSocket from 'ws';
import { startDisplay, launchChrome } from './chrome.js';
import { Tabs } from './tabs.js';
import { startStream } from './stream.js';
import { handleInput } from './input.js';
import { attachNatives } from './natives.js';

const env = process.env;
const width = Number(env.WIDTH), height = Number(env.HEIGHT), dpr = Number(env.DPR);

await startDisplay();
const browser = await launchChrome({ dpr, ua: env.UA });
// a crashed Chrome would leave a frozen share; exiting closes the WS and the server reports share-error
browser.on('disconnected', () => process.exit(1));
const ws = new WebSocket(env.AGENT_WS);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const emit = m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
emit({ type: 'hello', sessionId: env.SESSION_ID, token: env.TOKEN });
ws.on('close', () => process.exit(0));

const tabs = await Tabs.create(browser, { width, height, startUrl: env.START_URL, emit });
const natives = attachNatives(tabs, emit);
const stream = startStream({ width, height, dpr, host: env.JANUS_HOST, port: Number(env.RTP_PORT) });
emit({ type: 'ready' });

const routes = {
  tab: m => (m.action === 'new' ? tabs.newTab() : m.action === 'close' ? tabs.close(m.id) : tabs.activate(m.id)),
  nav: m => (m.action === 'go' ? tabs.go(m.url ?? '') : tabs[m.action]()),
  resize: async m => { await tabs.setViewport(m.w, m.h); stream.restart(m.w, m.h); },
  resync: () => tabs.resync(),
  touch: m => handleInput(tabs.activeCdp(), m, tabs),
  wheel: m => handleInput(tabs.activeCdp(), m, tabs),
  mouse: m => handleInput(tabs.activeCdp(), m, tabs),
  key: m => handleInput(tabs.activeCdp(), m, tabs),
  text: m => handleInput(tabs.activeCdp(), m, tabs),
  'dialog-reply': m => natives.dialogReply(m),
  'pick-reply': m => natives.pickReply(m),
  'file-reply': m => natives.fileReply(m),
};

ws.on('message', async raw => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  try { await routes[m.type]?.(m); } catch (e) { console.error(m.type, e.message); }
});
