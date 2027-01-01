import WebSocket from 'ws';
import { startAudio, launchChrome } from './chrome.js';
import { Tabs } from './tabs.js';
import { streamAudio } from './audio.js';
import { startCompositor, screenSize } from './compositor.js';
import { handleInput } from './input.js';
import { attachNatives } from './natives.js';
import { reaches } from './isolated.js';

// A warm-pool container: boot Chrome on a blank page, report in, answer health checks, and wait for a share to
// `claim` it with the customer's size, UA and RTP port. One claim per container; the server removes it afterwards.
const env = process.env;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

const exposed = env.MUST_NOT_REACH && reaches(env.MUST_NOT_REACH);

// Chrome's screen and the video encoder in one; the size is a placeholder until a share claims the container
const screen = await startCompositor(screenSize(390, 668));
await startAudio();

let browser, openedAt, claim, tabs, natives;
async function openBrowser() {
  openedAt = Date.now();
  browser = await launchChrome({ wayland: screen.display });
  browser.on('disconnected', () => reopen().catch(e => { console.error('reopen', e.message); process.exit(1); }));
}
// Chrome is gone: someone closed the last tab or window (or it crashed). In a share, open it again. Exiting closes the
// WS and the server drops or fails this container.
async function reopen() {
  if (!claim || Date.now() - openedAt < 2000) process.exit(1);
  await openBrowser();
  await share();
}
const identity = ({ ua, platform, langs, tz, uaData }) => ({ ua, platform, langs, tz, uaData });
async function share() {
  // no customer yet: Chrome says what it is, only in Korean and on Korean time
  if (!claim.ua) Object.assign(claim, { langs: ['ko-KR', 'ko'], tz: 'Asia/Seoul' });
  tabs = await Tabs.create(browser, { ...screenSize(claim.w, claim.h), ...identity(claim), startUrl: env.START_URL, emit });
  natives = attachNatives(tabs, emit);
}

await openBrowser();
const [blank] = await browser.pages();
const ws = new WebSocket(env.AGENT_WS);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const emit = m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
ws.on('close', () => process.exit(0));

const input = m => handleInput(tabs, screen, m);
const resizeScreen = () => { const s = screenSize(claim.w, claim.h); screen.resize(s.width, s.height); tabs?.setSize(s); };
const routes = {
  // the renderer must still run JS, not just the process be alive: a hung Chrome misses the reply
  health: async () => { await withTimeout(blank.evaluate('1'), 2000); emit({ type: 'health-ok' }); },
  claim: async m => {
    delete routes.claim;
    claim = m;
    resizeScreen();
    await share();
    screen.start({ host: env.JANUS_HOST, port: m.rtpPort });
    streamAudio({ host: env.JANUS_HOST, port: m.audioPort });
    Object.assign(routes, shareRoutes);
    emit({ type: 'ready' });
  },
};
const shareRoutes = {
  // with ua: a customer came in after the start, or came back with another browser
  resize: async m => {
    const sized = m.w !== claim.w || m.h !== claim.h;
    Object.assign(claim, { w: m.w, h: m.h }, m.ua && identity(m));
    if (sized) resizeScreen();
    if (m.ua) await tabs.setIdentity(identity(m));
  },
  resync: () => tabs.resync(),
  bitrate: m => screen.bitrate(m.kbps), // a viewer's line got weaker or better
  touch: input, wheel: input, mouse: input, key: input, text: input, private: input,
  'file-reply': m => natives.fileReply(m),
  'geo-reply': m => natives.geoReply(m),
};

ws.on('message', async raw => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  try { await routes[m.type]?.(m); } catch (e) { console.error(m.type, e.message); }
});
if (env.MUST_NOT_REACH && await exposed) {
  console.error('this PC is within reach of the shared Chrome: is the firewall service running?');
  process.exit(1); // never offered to a share; the pool tries again with a new one
}
emit({ type: 'pool-ready', token: env.TOKEN });
