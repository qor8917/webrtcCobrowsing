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
  for (const id of ['share', 'screen', 'draw', 'flip', 'settings', 'photo']) assert.ok(agent.includes(`id="${id}"`), id);
});

test('두 페이지 모두 같은 버튼을 가진다: 사진은 서버가 말하기 전에는 숨어 있고, 같은 코드가 다룬다', () => {
  for (const page of ['agent', 'customer']) {
    const s = fs.readFileSync(new URL(`../${page}.html`, import.meta.url), 'utf8');
    assert.match(s, /<button id="photo"[^>]* hidden>/);
    assert.match(s, /const photos = initPhotos\(\{ \$, small, send: sock\.send, room, showToast: cb\.showToast \}\);/);
    assert.match(s, /handlers\.push\(photos\.onMessage\)/);
    assert.match(s, /photos\.onSharing\(on\)/);
    assert.match(s, /onScreen: on => photos\.onSharing\(on\)/); // our own screen too
    assert.match(s, /const leave = [^\n]*=> \(photos\.end\(\), /);
    assert.match(s, /guardBack\([^\n]*photos\.back\(\)/);
  }
});

// The place kept for the face beside the words is worth nothing if the face stands elsewhere
test('photos: the small picture is not where it was dragged to', () => {
  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css.match(/\.photos #remote\.live, \.photos #local \{[^}]*\}/)[0], /translate: none/);
});

// Android's WebView (our app) puts a play button of its own over a video that has no poster until its first frame
test('every video has a poster, so that no play button shows before the picture', () => {
  for (const f of ['agent.html', 'customer.html', 'cobrowse.js']) {
    const s = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const v of s.match(/<video[^>]*>|h\('video', \{[^}]*\}/g)) assert.match(v, /poster/, v);
  }
});
