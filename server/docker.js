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

export function browserContainerSpec({ sessionId, token, rtpPort, width, height, dpr, ua }) {
  return {
    Image: 'cobrowse-browser',
    Labels: { cobrowse: '1' },
    Env: [
      `SESSION_ID=${sessionId}`, `TOKEN=${token}`, `AGENT_WS=${AGENT_WS}`, 'JANUS_HOST=janus',
      `RTP_PORT=${rtpPort}`, `WIDTH=${width}`, `HEIGHT=${height}`, `DPR=${dpr}`, `UA=${ua}`,
      'START_URL=https://www.google.com',
    ],
    HostConfig: { NetworkMode: 'cobrowse-net', Memory: 2 * GiB, NanoCpus: 2e9, ShmSize: GiB, AutoRemove: true },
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
      const { json } = ok(await api('POST', '/containers/create', browserContainerSpec(opts)), 'create');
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
