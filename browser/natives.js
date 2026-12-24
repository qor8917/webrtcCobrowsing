import fs from 'node:fs/promises';
import path from 'node:path';

// What a site asks of the person's own device: a file, their location. Everything else Chrome shows on the shared screen.
// Each is turned into a message the clients render themselves; the first reply wins.
export function attachNatives(tabs, emit, { uploadDir = '/tmp/uploads', geoTimeoutMs = 60000 } = {}) {
  let seq = 0;
  const choosers = new Map(); // id -> { cdp, backendNodeId }
  const geos = new Map(); // id -> { page, pid, origin, timer }

  tabs.onPageRegistered(async e => {
    await e.cdp.send('Page.enable');
    await e.cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    e.cdp.on('Page.fileChooserOpened', ({ backendNodeId, mode }) => {
      const id = `f${++seq}`;
      choosers.set(id, { cdp: e.cdp, backendNodeId });
      emit({ type: 'filechooser', id, multiple: mode === 'selectMultiple' });
    });
  });

  tabs.onPageMessage((tabId, m) => {
    if (m.type !== 'geo') return;
    // the customer decides and their device supplies the position (server sends geo-request only to them)
    const id = `g${++seq}`;
    const timer = setTimeout(() => api.geoReply({ id, ok: false }), geoTimeoutMs); // nobody answered: deny
    geos.set(id, { page: tabs.entryOf(tabId)?.page, pid: m.pid, origin: String(m.origin).slice(0, 300), timer });
    emit({ type: 'geo-request', id, origin: String(m.origin).slice(0, 300) });
  });

  const api = {
    async geoReply({ id, ok, lat, lng, acc }) {
      const g = geos.get(id);
      if (!g) return;
      geos.delete(id);
      clearTimeout(g.timer);
      if (ok) await tabs.setGeo({ latitude: lat, longitude: lng, accuracy: acc });
      // an empty list denies: a site the customer refused can't keep an earlier grant
      await tabs.browser.defaultBrowserContext().overridePermissions(g.origin, ok ? ['geolocation'] : [])
        .catch(err => console.error('geo permission', err.message));
      // the page's real call runs now: it reads the override, or is refused (--deny-permission-prompts) when not allowed
      await g.page?.evaluate(pid => window.__cbGeo && window.__cbGeo(pid), g.pid).catch(err => console.error('geo', err.message));
    },
    async fileReply({ id, files }) {
      const c = choosers.get(id);
      if (!c) return;
      choosers.delete(id);
      if (!files.length) return; // cancelled
      const dir = path.join(uploadDir, id);
      await fs.mkdir(dir, { recursive: true });
      const paths = [];
      for (const [i, f] of files.entries()) {
        const base = path.basename(f.name);
        const p = path.join(dir, base && base !== '.' && base !== '..' ? base : `file${i}`);
        await fs.writeFile(p, Buffer.from(f.data, 'base64'));
        paths.push(p);
      }
      await c.cdp.send('DOM.setFileInputFiles', { files: paths, backendNodeId: c.backendNodeId });
    },
  };
  return api;
}
