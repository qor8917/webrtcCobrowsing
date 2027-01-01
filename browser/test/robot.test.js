import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setup, waitFor, wait } from './helpers.js';

const CUSTOMER = 'Mozilla/5.0 (Linux; Android 15; SM-S928N) CustomerPhone/1.0 Mobile';
const t = await setup({ ua: CUSTOMER, langs: ['en-US'], tz: 'America/New_York' });

test('sites are not told that a robot drives this Chrome: people do', async () => {
  assert.equal(await t.page().evaluate('navigator.webdriver'), false);
});

test('nobody gets to the port we drive Chrome by, whatever they call this container', async () => {
  for (const host of ['127.0.0.1', 'localhost', '0.0.0.0', '[::1]', '127.0.0.2', '2130706433', 'localhost.']) {
    const page = await t.browser.newPage();
    const r = await page.goto(`http://${host}:9333/json/version`, { timeout: 5000 }).catch(e => e.message);
    assert.match(String(r), /ERR_BLOCKED_BY_ADMINISTRATOR/, host);
    await page.close();
  }
  // nor does a site's own script
  const got = await t.page().evaluate(async () => {
    const read = await fetch('http://127.0.0.1:9333/json/version').then(r => r.text(), () => 'no');
    const ws = await new Promise(r => { const s = new WebSocket('ws://127.0.0.1:9333/devtools/browser'); s.onopen = () => r('open'); s.onerror = () => r('no'); });
    return [read, ws];
  });
  assert.deepEqual(got, ['no', 'no']);
});

test("a site's popup asks for its page as the customer's phone, from the first request", async () => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.headers['user-agent']); res.end('<p>popup'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await t.page().evaluate(u => { window.open(u, 'p', 'width=400,height=500'); }, `http://127.0.0.1:${server.address().port}/`);
  const popup = await waitFor(() => [...t.tabs.entries.values()].find(e => e.page.url().includes(`:${server.address().port}`))?.page);
  await wait(300); // the session that held it has let go by now: all of it stays on
  await popup.reload();
  const js = await popup.evaluate(() => [navigator.userAgent, Intl.DateTimeFormat().resolvedOptions().timeZone, Intl.DateTimeFormat().resolvedOptions().locale]);
  server.closeAllConnections(); server.close();
  assert.ok(seen.length >= 2);
  assert.deepEqual([...new Set(seen)], [CUSTOMER]);
  assert.deepEqual(js, [CUSTOMER, 'America/New_York', 'en-US']);
});

test('without a customer Chrome says what it is, in Korean and on Korean time', async () => {
  await t.close(); // one Chrome at a time: they share the port
  const alone = await setup({ langs: ['ko-KR', 'ko'], tz: 'Asia/Seoul' });
  try {
    const js = await alone.page().evaluate(() => [navigator.userAgent, navigator.platform, navigator.userAgentData.platform, navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone]);
    assert.match(js[0], /X11; Linux x86_64.*Chrome\//);
    assert.deepEqual(js.slice(1), ['Linux x86_64', 'Linux', 'ko-KR', 'Asia/Seoul']);
  } finally { await alone.close(); }
});
