import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { attachClientSockets, attachAgentSockets } from '../sockets.js';

let servers = [], base = {};
const seen = [], conns = [];
const rooms = {
  async onClientMessage(conn, msg) { seen.push(msg.type); if (msg.type === 'join') conns.push(conn); if (msg.type === 'join') conn.send(JSON.stringify({ type: 'joined' })); },
  async onClientClose() {}, async onAgentMessage() {}, async onAgentClose() {},
};
// separate HTTP servers, as in index.js (HTTPS for clients, internal HTTP for agents)
before(async () => {
  for (const [path, attach] of [['/ws', attachClientSockets], ['/agent', attachAgentSockets]]) {
    const s = http.createServer(); attach(s, rooms, { isAgent: cookie => cookie === 'in=1', guestOf: cookie => cookie ?? 'none' });
    await new Promise(r => s.listen(0, '127.0.0.1', r));
    servers.push(s); base[path] = `ws://127.0.0.1:${s.address().port}`;
  }
});
after(() => servers.forEach(s => s.close()));

const openUrl = (u, headers) => new Promise((resolve, reject) => {
  const w = new WebSocket(u, { headers });
  w.on('open', () => resolve(w)); w.on('error', reject);
});
const open = path => openUrl(base[path] + path);
const closed = w => new Promise(r => w.on('close', r));

test('a file upload at the 7MiB cap is accepted (payload limit above the validator cap)', async () => {
  const w = await open('/ws');
  w.send(JSON.stringify({ type: 'join', room: 'r', role: 'customer' }));
  const data = 'A'.repeat(Math.ceil(7 * 1024 * 1024 * 4 / 3));
  w.send(JSON.stringify({ type: 'file-reply', id: 'f1', files: [{ name: 'a.bin', data }] }));
  await new Promise(r => setTimeout(r, 300));
  assert.equal(w.readyState, WebSocket.OPEN);
  w.close();
});

test('a connection is an agent only with the login cookie', async () => {
  for (const [headers, want] of [[{ cookie: 'in=1' }, true], [{ cookie: 'in=0' }, false], [{}, false]]) {
    const w = await openUrl(base['/ws'] + '/ws', headers);
    const reply = new Promise(r => w.once('message', r));
    w.send(JSON.stringify({ type: 'join', room: 'r', role: 'agent' }));
    await reply;
    assert.equal(conns.at(-1).isAgent, want);
    w.close();
  }
});

test('a web page in the shared browser cannot pose as its agent: browsers send an Origin, ours does not', async () => {
  await assert.rejects(openUrl(base['/agent'] + '/agent', { origin: 'https://evil.com' }), /401/);
  (await openUrl(base['/agent'] + '/agent')).close();
});

test('what a refused message held (typed text) is not written to the log', async t => {
  const log = t.mock.method(console, 'log', () => {});
  const w = await open('/ws');
  w.send(JSON.stringify({ type: 'text', value: 'my secret' }));
  await new Promise(r => setTimeout(r, 100));
  w.close();
  const lines = log.mock.calls.map(c => c.arguments.join(' '));
  assert.ok(lines.some(l => /rejected.*text/.test(l)), lines.join());
  assert.ok(!lines.join().includes('my secret'));
});

// The server runs in a child process: an unhandled ws 'error' kills the process, which node:test would hide in-process.
const SERVER_SRC = `
import http from 'node:http';
import { spawn } from 'node:child_process';
import { attachClientSockets, attachAgentSockets } from ${JSON.stringify(new URL('../sockets.js', import.meta.url).href)};
const rooms = { async onClientMessage(c, m) { if (m.type === 'join') c.send(JSON.stringify({ type: 'joined' })); },
  async onClientClose() {}, async onAgentMessage() {}, async onAgentClose() {} };
const ports = [];
for (const attach of [attachClientSockets, attachAgentSockets]) {
  const s = http.createServer(); attach(s, rooms, { isAgent: () => true, guestOf: () => 'g' });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); ports.push(s.address().port);
}
console.log(JSON.stringify(ports));`;

for (const path of ['/ws', '/agent']) {
  test(`oversized frame on ${path} closes that socket but the server keeps serving`, async t => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', SERVER_SRC], { cwd: new URL('..', import.meta.url) });
    t.after(() => child.kill());
    const [wsPort, agentPort] = await new Promise((res, rej) => {
      child.stdout.once('data', d => res(JSON.parse(d))); child.once('exit', c => rej(new Error('server exited ' + c)));
    });
    const url = p => `ws://127.0.0.1:${p === '/ws' ? wsPort : agentPort}${p}`;
    const bad = await openUrl(url(path));
    const done = closed(bad);
    bad.send('x'.repeat(13 * 1024 * 1024));
    await done;
    await new Promise(r => setTimeout(r, 200));
    assert.equal(child.exitCode, null, 'server process must still be running');
    const good = await openUrl(url('/ws'));
    const reply = new Promise(r => good.once('message', d => r(JSON.parse(d))));
    good.send(JSON.stringify({ type: 'join', room: 'r2', role: 'agent' }));
    assert.deepEqual(await reply, { type: 'joined' });
    good.close();
  });
}

test('a connection is the photo owner\'s only when the cookie says so', async () => {
  const s = http.createServer(); attachClientSockets(s, rooms, { isAgent: () => true, guestOf: () => 'g', isOwner: cookie => cookie === 'owner=1' });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); servers.push(s);
  for (const [headers, want] of [[{ cookie: 'owner=1' }, true], [{}, false]]) {
    const w = await openUrl(`ws://127.0.0.1:${s.address().port}/ws`, headers), reply = new Promise(r => w.once('message', r));
    w.send(JSON.stringify({ type: 'join', room: 'r', role: 'agent' }));
    await reply;
    assert.equal(conns.at(-1).isOwner, want);
    w.close();
  }
});
