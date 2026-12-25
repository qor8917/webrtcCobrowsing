import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launchChrome } from '../chrome.js';
import { startCompositor, screenSize } from '../compositor.js';

const read = (pid, file) => { try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8'); } catch { return ''; } };

test("Chrome runs in its own sandbox, as an ordinary user without privileges", async t => {
  const screen = await startCompositor(screenSize(390, 668));
  const browser = await launchChrome({ wayland: screen.display });
  t.after(async () => { await browser.close(); screen.stop?.(); });
  const page = await browser.newPage();
  await page.goto('chrome://sandbox');
  assert.match(await page.evaluate('document.body.innerText'), /You are adequately sandboxed/);

  const chrome = fs.readdirSync('/proc').filter(p => /^\d+$/.test(p) && read(p, 'cmdline').includes('/chrome/chrome'));
  const renderers = chrome.filter(p => read(p, 'cmdline').includes('--type=renderer'));
  assert.ok(renderers.length);
  for (const p of chrome) assert.doesNotMatch(read(p, 'cmdline'), /--no-sandbox/);
  for (const p of chrome) assert.doesNotMatch(read(p, 'status'), /^Uid:\s+0\b/m);
  for (const p of renderers) {
    assert.match(read(p, 'status'), /^CapEff:\s+0+$/m);
    assert.notEqual(fs.readlinkSync(`/proc/${p}/ns/pid`), fs.readlinkSync('/proc/self/ns/pid'));
  }
});
