import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserContainerSpec, createDocker } from '../docker.js';

const opts = { sessionId: 's1', token: 't', rtpPort: 5000, width: 390, height: 668, dpr: 2, ua: 'UA' };

test('browserContainerSpec pins image, env, limits, network', () => {
  const s = browserContainerSpec(opts);
  assert.equal(s.Image, 'cobrowse-browser');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.deepEqual([...s.Env].sort(), ['AGENT_WS=ws://server:3001/agent', 'DPR=2', 'HEIGHT=668', 'JANUS_HOST=janus',
    'RTP_PORT=5000', 'SESSION_ID=s1', 'START_URL=https://www.google.com', 'TOKEN=t', 'UA=UA', 'WIDTH=390'].sort());
  assert.deepEqual(s.HostConfig, { NetworkMode: 'cobrowse-net', Memory: 1073741824, NanoCpus: 1e9,
    ShmSize: 1073741824, AutoRemove: true });
});
test('createBrowser creates then starts', async () => {
  const calls = [];
  const api = async (m, p, b) => { calls.push([m, p]); return { status: m === 'POST' && p.endsWith('/create') ? 201 : 204, json: { Id: 'c1' } }; };
  assert.equal(await createDocker({ api }).createBrowser(opts), 'c1');
  assert.deepEqual(calls, [['POST', '/containers/create'], ['POST', '/containers/c1/start']]);
});
test('createBrowser throws on docker error', async () => {
  const api = async () => ({ status: 404, json: { message: 'No such image: cobrowse-browser' } });
  await assert.rejects(createDocker({ api }).createBrowser(opts), /No such image/);
});
test('removeContainer ignores 404', async () => {
  const api = async () => ({ status: 404, json: {} });
  await createDocker({ api }).removeContainer('gone');
});
test('removeAllBrowsers deletes every labeled container', async () => {
  const calls = [];
  const api = async (m, p) => {
    calls.push([m, p]);
    return m === 'GET' ? { status: 200, json: [{ Id: 'a' }, { Id: 'b' }] } : { status: 204, json: null };
  };
  await createDocker({ api }).removeAllBrowsers();
  assert.match(calls[0][1], /^\/containers\/json\?all=true&filters=/);
  assert.ok(decodeURIComponent(calls[0][1]).includes('"label":["cobrowse=1"]'));
  assert.deepEqual(calls.slice(1), [['DELETE', '/containers/a?force=true'], ['DELETE', '/containers/b?force=true']]);
});
