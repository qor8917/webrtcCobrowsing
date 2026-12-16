import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, waitFor } from './helpers.js';

// pool containers launch before the customer is known, so the customer's UA is applied per tab at claim time
const UA = 'Mozilla/5.0 (Linux; Android 15; SM-S928N) CustomerPhone/1.0 Mobile';
// a Chromium customer: their client hints go on too (a Safari customer sends none, identity.test.js)
const uaData = { brands: [{ brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }], mobile: true, wow64: false,
  platform: 'Android', platformVersion: '15.0.0', architecture: '', model: 'SM-S928N', bitness: '' };
const t = await setup({ ua: UA, uaData });
after(() => t.close());

test('the first tab and new tabs send the customer UA', async () => {
  assert.equal(await t.tabs.activePage().evaluate('navigator.userAgent'), UA);
  const id = await t.tabs.newTab();
  const page = t.tabs.entryOf(id).page;
  assert.equal(await page.evaluate('navigator.userAgent'), UA);
  // the request header too, not just the JS property
  const res = await page.goto(`${t.base}/page.html`);
  const h = res.request().headers();
  assert.equal(h['user-agent'], UA);
  assert.match(h['sec-ch-ua'], /"Google Chrome";v="131"/);
  assert.equal(h['sec-ch-ua-platform'], '"Android"');
  assert.equal(await page.evaluate('navigator.userAgentData.mobile'), true);
  await t.tabs.close(id);
  await waitFor(() => t.tabs.entries.size === 1);
});
