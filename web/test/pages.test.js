import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// A page's script that uses $ above its own line stops right there: the agent's call page once did, for every call.
for (const page of ['agent', 'customer', 'phone', 'photos']) {
  test(`${page}.html: nothing uses $ before it is there`, () => {
    const script = fs.readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8').split('<script type="module">')[1];
    const made = script.search(/\$ = id =>/);
    assert.ok(made > 0);
    assert.ok(script.search(/\$\('/) > made);
  });
}

test('both sides of a call have the same buttons and settings', () => {
  const [agent, customer] = ['agent', 'customer'].map(p => fs.readFileSync(new URL(`../${p}.html`, import.meta.url), 'utf8').match(/<section id="stage"[^]*?(?=<script)/)[0]);
  assert.equal(customer, agent);
  for (const id of ['share', 'screen', 'draw', 'flip', 'settings']) assert.ok(agent.includes(`id="${id}"`), id);
});

// Android's WebView (our app) puts a play button of its own over a video that has no poster until its first frame
test('every video has a poster, so that no play button shows before the picture', () => {
  for (const f of ['agent.html', 'customer.html', 'cobrowse.js']) {
    const s = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const v of s.match(/<video[^>]*>|h\('video', \{[^}]*\}/g)) assert.match(v, /poster/, v);
  }
});
