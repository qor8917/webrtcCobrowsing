import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { containerSpec, createDocker, nvidiaRenderNode } from '../docker.js';

// pool containers start before any customer exists: only the token they report in with
const opts = { token: 't' };
const chrome = { token: 't', target: 'chrome' };

test('chrome containerSpec pins image, env, limits, network', () => {
  const s = containerSpec(chrome);
  assert.equal(s.Image, 'cobrowse-browser');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.deepEqual([...s.Env].sort(), ['AGENT_WS=ws://server:3001/agent', 'JANUS_HOST=janus',
    'START_URL=https://www.google.com', 'TOKEN=t'].sort());
  assert.deepEqual(s.HostConfig, { NetworkMode: 'cobrowse-net', Memory: 2147483648, NanoCpus: 8e9,
    ShmSize: 1073741824, AutoRemove: true });
});
test('android containerSpec: its own image, /dev/kvm, the GPU (WSL D3D12), 4GB, 8 cores, same label', () => {
  const s = containerSpec({ token: 't', target: 'android' });
  assert.equal(s.Image, 'cobrowse-android');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.ok(s.Env.includes('TOKEN=t') && s.Env.includes('JANUS_HOST=janus'));
  assert.ok(s.Env.includes('LD_LIBRARY_PATH=/usr/lib/wsl/lib'));
  assert.deepEqual(s.HostConfig, { NetworkMode: 'cobrowse-net', Memory: 4 * 1073741824, NanoCpus: 8e9, AutoRemove: true,
    Devices: [{ PathOnHost: '/dev/kvm', PathInContainer: '/dev/kvm', CgroupPermissions: 'rwm' }],
    DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }], Binds: ['/usr/lib/wsl:/usr/lib/wsl:ro'] });
});
test('chrome-gpu containerSpec: NVIDIA runtime with NVENC, only the NVIDIA render node, the GPU pipeline switched on', () => {
  process.env.GPU_RENDER_NODE = '/dev/dri/renderD129';
  const s = containerSpec({ token: 't', target: 'chrome-gpu' });
  delete process.env.GPU_RENDER_NODE;
  assert.equal(s.Image, 'cobrowse-browser-gpu');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.deepEqual([...s.Env].sort(), ['AGENT_WS=ws://server:3001/agent', 'GPU_PIPELINE=1', 'JANUS_HOST=janus',
    'NVIDIA_DRIVER_CAPABILITIES=all', 'START_URL=https://www.google.com', 'TOKEN=t']);
  assert.deepEqual(s.HostConfig, { NetworkMode: 'cobrowse-net', Memory: 2 * 1073741824, NanoCpus: 4e9, AutoRemove: true,
    ShmSize: 1073741824,
    Devices: [{ PathOnHost: '/dev/dri/renderD129', PathInContainer: '/dev/dri/renderD129', CgroupPermissions: 'rwm' }],
    DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }] });
});
function drm(nodes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drm-'));
  for (const [name, vendor] of Object.entries(nodes)) {
    fs.mkdirSync(path.join(dir, name, 'device'), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'device', 'vendor'), vendor + '\n');
  }
  return dir;
}
test('the NVIDIA render node is found by vendor: a laptop lists the integrated GPU first', () => {
  assert.equal(nvidiaRenderNode(drm({ renderD128: '0x1002', renderD129: '0x10de', card1: '0x10de' })), '/dev/dri/renderD129');
});
test('without an NVIDIA GPU the error says what to set', () => {
  assert.throws(() => nvidiaRenderNode(drm({ renderD128: '0x1002' })), /GPU_RENDER_NODE/);
});
test('createBrowser uses the target it was made for', async () => {
  let body;
  const api = async (m, p, b) => { if (b) body = b; return { status: 201, json: { Id: 'c1' } }; };
  await createDocker({ api, target: 'android' }).createBrowser(opts);
  assert.equal(body.Image, 'cobrowse-android');
});
test('createBrowser creates then starts', async () => {
  const calls = [];
  const api = async (m, p, b) => { calls.push([m, p]); return { status: m === 'POST' && p.endsWith('/create') ? 201 : 204, json: { Id: 'c1' } }; };
  assert.equal(await createDocker({ api, target: 'chrome' }).createBrowser(opts), 'c1');
  assert.deepEqual(calls, [['POST', '/containers/create'], ['POST', '/containers/c1/start']]);
});
test('createBrowser throws on docker error', async () => {
  const api = async () => ({ status: 404, json: { message: 'No such image: cobrowse-browser' } });
  await assert.rejects(createDocker({ api, target: 'chrome' }).createBrowser(opts), /No such image/);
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
