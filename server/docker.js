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

// A pool container knows no customer yet: size, UA and RTP port arrive later in the `claim` message.
// Each target is its own image (browser/ or android/); the shared label lets one cleanup remove either.
export function containerSpec({ token, target }) {
  const t = TARGETS[target];
  return {
    Image: t.image,
    Labels: { cobrowse: '1' },
    Env: [`TOKEN=${token}`, `AGENT_WS=${AGENT_WS}`, 'JANUS_HOST=janus', 'START_URL=https://www.google.com',
      ...(t.gpu ? ['LD_LIBRARY_PATH=/usr/lib/wsl/lib'] : [])],
    HostConfig: {
      NetworkMode: 'cobrowse-net', Memory: t.memoryGiB * GiB, NanoCpus: t.cpus * 1e9, AutoRemove: true,
      ...(t.shmGiB && { ShmSize: t.shmGiB * GiB }),
      // the emulator is unusably slow without hardware virtualization
      ...(t.kvm && { Devices: [{ PathOnHost: '/dev/kvm', PathInContainer: '/dev/kvm', CgroupPermissions: 'rwm' }] }),
      // Docker Desktop (WSL2) hands the Windows GPU in as /dev/dxg; Mesa's d3d12 driver needs WSL's DirectX libraries
      ...(t.gpu && { DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }], Binds: ['/usr/lib/wsl:/usr/lib/wsl:ro'] }),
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
