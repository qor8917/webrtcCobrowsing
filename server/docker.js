import fs from 'node:fs';
import http from 'node:http';
import { TARGETS } from './targets.js';

const AGENT_WS = process.env.AGENT_WS ?? 'ws://server:3001/agent';
const GiB = 1024 * 1024 * 1024;

// Docker Engine API over the mounted unix socket; no client library needed for 4 calls.
export function dockerApi(method, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: '/var/run/docker.sock', path: '/v1.43' + path, method,
      headers: body ? { 'content-type': 'application/json' } : {},
    }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { message: text }; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

// The host's NVIDIA render node, by PCI vendor: a laptop's integrated GPU has one too and the numbering varies.
// Containers see the host's /sys, so this works from the server's.
export function nvidiaRenderNode(drm = '/sys/class/drm') {
  const vendor = n => { try { return fs.readFileSync(`${drm}/${n}/device/vendor`, 'utf8').trim(); } catch { return null; } };
  const names = fs.existsSync(drm) ? fs.readdirSync(drm) : [];
  const node = names.find(n => n.startsWith('renderD') && vendor(n) === '0x10de');
  if (!node) throw new Error('no NVIDIA render node on this host; set GPU_RENDER_NODE (e.g. /dev/dri/renderD128)');
  return `/dev/dri/${node}`;
}

// What each kind of GPU access (targets.js `gpu`) adds to a container
const GPU = {
  // Docker Desktop (WSL2) hands the Windows GPU in as /dev/dxg; Mesa's d3d12 driver needs WSL's DirectX libraries
  wsl: () => ({ env: ['LD_LIBRARY_PATH=/usr/lib/wsl/lib'], binds: ['/usr/lib/wsl:/usr/lib/wsl:ro'] }),
  // NVIDIA Container Toolkit brings the driver (all = also EGL and NVENC); the render node is for the compositor
  nvidia: () => ({ env: ['NVIDIA_DRIVER_CAPABILITIES=all', 'GPU_PIPELINE=1'], device: process.env.GPU_RENDER_NODE || nvidiaRenderNode() }),
};

// A pool container knows no customer yet: size, UA and RTP port arrive later in the `claim` message.
// Each target is its own image (browser/ or android/); the shared label lets one cleanup remove either.
export function containerSpec({ token, target }) {
  const t = TARGETS[target];
  const gpu = t.gpu && GPU[t.gpu]();
  // the emulator is unusably slow without hardware virtualization (kvm)
  const devices = [t.kvm && '/dev/kvm', gpu?.device].filter(Boolean);
  return {
    Image: t.image,
    Labels: { cobrowse: '1' },
    Env: [`TOKEN=${token}`, `AGENT_WS=${AGENT_WS}`, 'JANUS_HOST=janus', 'START_URL=https://www.google.com',
      ...(gpu ? gpu.env : [])],
    HostConfig: {
      NetworkMode: 'cobrowse-net', Memory: t.memoryGiB * GiB, NanoCpus: t.cpus * 1e9, AutoRemove: true,
      ...(t.shmGiB && { ShmSize: t.shmGiB * GiB }),
      ...(devices.length && { Devices: devices.map(d => ({ PathOnHost: d, PathInContainer: d, CgroupPermissions: 'rwm' })) }),
      ...(gpu && { DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }] }),
      ...(gpu?.binds && { Binds: gpu.binds }),
    },
  };
}

export function createDocker({ api = dockerApi, target } = {}) {
  const ok = (r, what) => {
    if (r.status >= 300) throw new Error(`docker ${what} failed (${r.status}): ${r.json?.message ?? ''}`);
    return r;
  };
  const removeContainer = async id => {
    const r = await api('DELETE', `/containers/${id}?force=true`);
    if (r.status !== 404) ok(r, 'remove');
  };
  return {
    async createBrowser(opts) {
      const { json } = ok(await api('POST', '/containers/create', containerSpec({ ...opts, target })), 'create');
      ok(await api('POST', `/containers/${json.Id}/start`), 'start');
      return json.Id;
    },
    removeContainer,
    async removeAllBrowsers() {
      const filters = encodeURIComponent(JSON.stringify({ label: ['cobrowse=1'] }));
      const { json } = ok(await api('GET', `/containers/json?all=true&filters=${filters}`), 'list');
      for (const c of json) await removeContainer(c.Id);
    },
  };
}
