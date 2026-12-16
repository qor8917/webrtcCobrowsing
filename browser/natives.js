import fs from 'node:fs/promises';
import path from 'node:path';

// Browser-native UI that the video can't carry: JS dialogs, <select>/date pickers, file chooser, location permission.
// Each is turned into a message the clients render themselves; the first reply wins.
export function attachNatives(tabs, emit, { uploadDir = '/tmp/uploads', geoTimeoutMs = 60000 } = {}) {
  let seq = 0;
  const dialogs = new Map(); // id -> puppeteer Dialog
  const picks = new Map(); // id -> { page, pid }
  const choosers = new Map(); // id -> { cdp, backendNodeId }
  const geos = new Map(); // id -> { page, pid, origin, timer }

  tabs.onPageRegistered(async e => {
    e.page.on('dialog', async d => {
      const id = `d${++seq}`;
      dialogs.set(id, d);
      if (tabs.activeId !== e.id) await tabs.activate(e.id);
      emit({ type: 'dialog', id, kind: d.type(), message: d.message(), defaultValue: d.defaultValue() });
    });
    await e.cdp.send('Page.enable');
    await e.cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
    e.cdp.on('Page.fileChooserOpened', ({ backendNodeId, mode }) => {
      const id = `f${++seq}`;
      choosers.set(id, { cdp: e.cdp, backendNodeId });
      emit({ type: 'filechooser', id, multiple: mode === 'selectMultiple' });
    });
  });

  tabs.onPageMessage((tabId, m) => {
    if (m.type === 'geo') {
      // the customer decides and their device supplies the position (server sends geo-request only to them)
      const id = `g${++seq}`;
      const timer = setTimeout(() => api.geoReply({ id, ok: false }), geoTimeoutMs); // nobody answered: deny
      geos.set(id, { page: tabs.entryOf(tabId)?.page, pid: m.pid, origin: String(m.origin).slice(0, 300), timer });
      return emit({ type: 'geo-request', id, origin: String(m.origin).slice(0, 300) });
    }
    if (m.type !== 'pick') return;
    const id = `p${++seq}`;
    picks.set(id, { page: tabs.entryOf(tabId)?.page, pid: m.pid });
    const { pid, ...rest } = m;
    emit({ ...rest, id });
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
    async dialogReply({ id, accept, text }) {
      const d = dialogs.get(id);
      if (!d) return; // already answered by the other side
      dialogs.delete(id);
      try { accept ? await d.accept(text) : await d.dismiss(); } catch (err) { console.error('dialog', err.message); }
      emit({ type: 'dialog-close', id });
    },
    async pickReply({ id, value }) {
      const p = picks.get(id);
      if (!p) return;
      picks.delete(id);
      await p.page?.evaluate((pid, v) => window.__cbPick && window.__cbPick(pid, v), p.pid, value).catch(err => console.error('pick', err.message));
      emit({ type: 'pick-close', id });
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
