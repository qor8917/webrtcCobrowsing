import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { containerSpec, createDocker, nvidiaRenderNode } from '../docker.js';

// pool containers start before any customer exists: only the token they report in with
const opts = { token: 't', gid: 990 }; // gid: who may open the render node, read from it on a real host
process.env.GPU_RENDER_NODE = '/dev/dri/renderD129'; // the machine running the tests may have no NVIDIA GPU

test('containerSpec: limits, network, NVIDIA runtime with NVENC, only the NVIDIA render node', () => {
  const s = containerSpec(opts);
  assert.equal(s.Image, 'cobrowse-browser-gpu');
  assert.deepEqual(s.Labels, { cobrowse: '1' });
  assert.deepEqual([...s.Env].sort(), ['AGENT_WS=ws://server:3001/agent', 'JANUS_HOST=janus', 'MUST_NOT_REACH=172.30.77.1:8443',
    'NVIDIA_DRIVER_CAPABILITIES=all', 'START_URL=https://www.naver.com', 'TOKEN=t']);
  const { SecurityOpt, ...host } = s.HostConfig; // see the next test
  assert.deepEqual(host, { NetworkMode: 'cobrowse-browsers', Memory: 2 * 1073741824, NanoCpus: 4e9, AutoRemove: true,
    ShmSize: 1073741824, CapDrop: ['ALL'], GroupAdd: ['990'],
    Devices: [{ PathOnHost: '/dev/dri/renderD129', PathInContainer: '/dev/dri/renderD129', CgroupPermissions: 'rwm' }],
    DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }] });
});

test("containerSpec: Docker's own syscall rules, plus only what Chrome's sandbox needs", () => {
  const [noNew, profile, ...rest] = containerSpec(opts).HostConfig.SecurityOpt;
  assert.equal(noNew, 'no-new-privileges');
  assert.deepEqual(rest, [], 'nothing unconfined');
  const { defaultAction, syscalls } = JSON.parse(profile.replace(/^seccomp=/, ''));
  assert.equal(defaultAction, 'SCMP_ACT_ERRNO');
  const free = name => syscalls.filter(r => r.names.includes(name) && r.action === 'SCMP_ACT_ALLOW' && !r.includes?.caps && !r.includes?.arches);
  for (const name of ['mount', 'umount2', 'setns', 'bpf', 'pivot_root', 'keyctl']) assert.deepEqual(free(name), [], name);
  // mount, cgroup, uts and ipc namespaces stay closed: their flags must be 0
  assert.deepEqual(free('unshare').map(r => r.args), [[{ index: 0, value: 0x0E020000, valueTwo: 0, op: 'SCMP_CMP_MASKED_EQ' }]]);
  assert.equal(free('chroot').length, 1);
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
