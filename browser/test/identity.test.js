import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';

// an iPhone customer abroad: the shared Chrome must look like their Safari, in their language and time zone
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const t = await setup({ ua: UA, platform: 'iPhone', langs: ['en-US', 'en'], tz: 'America/New_York' });
after(() => t.close());

test('JS sees the customer platform, languages and time zone; no Chromium client hints', async () => {
  const page = t.tabs.activePage();
  await page.reload();
  const js = await page.evaluate(() => ({ platform: navigator.platform, langs: [...navigator.languages], tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: Intl.DateTimeFormat().resolvedOptions().locale, uad: 'userAgentData' in navigator, offset: new Date('2026-01-15T12:00:00Z').getTimezoneOffset() }));
  assert.deepEqual(js, { platform: 'iPhone', langs: ['en-US', 'en'], tz: 'America/New_York', locale: 'en-US', uad: false, offset: 300 });
});

test('requests carry their UA and Accept-Language, and no Sec-CH-UA (as Safari)', async () => {
  const id = await t.tabs.newTab();
  const res = await t.tabs.entryOf(id).page.goto(`${t.base}/page.html`);
  const h = res.request().headers();
  assert.equal(h['user-agent'], UA);
  assert.match(h['accept-language'], /^en-US,en/);
  assert.equal(Object.keys(h).some(k => k.startsWith('sec-ch-ua')), false);
  await t.tabs.close(id);
  await waitFor(() => t.tabs.entries.size === 1);
});
