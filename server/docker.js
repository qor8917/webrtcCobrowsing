import fs from 'node:fs';
import http from 'node:http';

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

// A pool container (browser/) knows no customer yet: size, UA and RTP port arrive later in the `claim` message.
export function containerSpec({ token }) {
  const node = process.env.GPU_RENDER_NODE || nvidiaRenderNode();
  return {
    Image: 'cobrowse-browser-gpu',
    Labels: { cobrowse: '1' },
    // NVIDIA Container Toolkit brings the driver (all = also EGL and NVENC); the render node is for the compositor
    Env: [`TOKEN=${token}`, `AGENT_WS=${AGENT_WS}`, 'JANUS_HOST=janus', 'START_URL=https://www.google.com', 'NVIDIA_DRIVER_CAPABILITIES=all'],
    HostConfig: {
      NetworkMode: 'cobrowse-net', Memory: 2 * GiB, NanoCpus: 4e9, ShmSize: GiB, AutoRemove: true,
      Devices: [{ PathOnHost: node, PathInContainer: node, CgroupPermissions: 'rwm' }],
      DeviceRequests: [{ Count: -1, Capabilities: [['gpu']] }],
    },
  };
}

export function createDocker({ api = dockerApi } = {}) {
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
      const { json } = ok(await api('POST', '/containers/create', containerSpec(opts)), 'create');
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
