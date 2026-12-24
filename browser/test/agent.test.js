// The whole agent, against a stand-in for the server and Janus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { waitFor, MOBILE_UA } from './helpers.js';
import { viewer } from './gpu.js';

const AGENT = fileURLToPath(new URL('../agent.js', import.meta.url));
// Reports what the customer would notice: the page's size, and taps by where they landed.
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#f00"><script>
const say = m => fetch('/say?' + m);
say('size=' + innerWidth + 'x' + innerHeight);
addEventListener('resize', () => say('size=' + innerWidth + 'x' + innerHeight));
addEventListener('touchstart', e => say('tap=' + Math.round(e.touches[0].clientX) + ',' + Math.round(e.touches[0].clientY)));
</script>`;

test('claim, picture, tap and rotation work end to end; losing the compositor ends the agent', { timeout: 40000 }, async () => {
  const said = [], got = [];
  const v = await viewer(); // before the servers: waiting for it would miss their 'listening'
  const web = http.createServer((req, res) => {
    if (req.url.startsWith('/say?')) said.push(req.url.slice(5));
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/' ? PAGE : '');
  }).listen(0, '127.0.0.1');
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const audio = dgram.createSocket('udp4').bind(0, '127.0.0.1');
  await Promise.all([once(web, 'listening'), once(wss, 'listening'), once(audio, 'listening')]);
  let sound = 0;
  audio.on('message', () => sound++);
  // the stream may open a frame before Chrome has painted at the new size, so wait for the page to reach the last corner;
  // then nothing else may be in the picture (a mouse cursor, an uncovered edge)
  const showsOnlyThePage = async size => {
    const red = (px, i) => px[i] > 200 && px[i + 1] < 60 && px[i + 2] < 60;
    const px = await waitFor(async () => { const p = await v.picture(size); return red(p, p.length - 3) && p; });
    let other = 0;
    for (let i = size.split('x')[0] * 90 * 3; // below Chrome's bars
      i < px.length; i += 3) if (!red(px, i)) other++;
    assert.equal(other, 0, `${other} pixels of the ${size} picture are not the page`);
  };

  const env = { ...process.env, AGENT_WS: `ws://127.0.0.1:${wss.address().port}`, TOKEN: 't', JANUS_HOST: '127.0.0.1', START_URL: `http://127.0.0.1:${web.address().port}/` };
  delete env.DISPLAY;
  const agent = spawn('node', [AGENT], { env, stdio: 'inherit' });
  const exited = once(agent, 'exit');
  try {
    const [ws] = await Promise.race([once(wss, 'connection'), exited.then(([code]) => assert.fail(`agent exited (${code}) before connecting`))]);
    ws.on('message', d => got.push(JSON.parse(d)));
    const send = m => ws.send(JSON.stringify(m));
    const heard = type => waitFor(() => got.find(m => m.type === type), 10000);
    assert.equal((await heard('pool-ready')).token, 't');
    send({ type: 'health' });
    await heard('health-ok');
    assert.equal(v.packets, 0, 'a waiting container sends nothing');

    send({ type: 'claim', w: 390, h: 668, ua: MOBILE_UA, rtpPort: v.port, audioPort: audio.address().port });
    await heard('ready');
    await waitFor(() => said.includes('size=390x600'));
    await showsOnlyThePage('500x856');
    await waitFor(() => sound > 0);

    send({ type: 'touch', from: 'customer', phase: 'start', points: [{ id: 0, x: 0.5, y: 0.25 }], t: 0 });
    send({ type: 'touch', from: 'customer', phase: 'end', points: [], t: 50 });
    await waitFor(() => said.includes('tap=195,99'));

    send({ type: 'resize', w: 668, h: 390 });
    await waitFor(() => said.includes('size=668x303'));
    await showsOnlyThePage('668x390');

    // closing the only tab closes Chrome: the share goes on with a new window
    said.length = 0;
    await new Promise(r => setTimeout(r, 2000));
    const x = 255 / 668, y = 20 / 390;
    for (const phase of ['down', 'up']) send({ type: 'mouse', from: 'agent', phase, x, y, clicks: 1 });
    await waitFor(() => said.includes('size=668x303'), 10000);
    await showsOnlyThePage('668x390');

    const pids = fs.readdirSync('/proc').filter(p => /^\d+$/.test(p) && (() => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('gpu/pipeline.py'); } catch { return false; } })());
    assert.equal(pids.length, 1, 'one pipeline process');
    pids.forEach(p => process.kill(p, 'SIGKILL'));
    assert.equal((await exited)[0], 1);
  } finally { agent.kill('SIGKILL'); wss.close(); web.closeAllConnections(); web.close(); v.close(); audio.close(); }
});
