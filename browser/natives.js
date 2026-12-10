import fs from 'node:fs/promises';
import path from 'node:path';

// Browser-native UI that the video can't carry: JS dialogs, <select>/date pickers, file chooser.
// Each is turned into a message the clients render themselves; the first reply wins.
export function attachNatives(tabs, emit, { uploadDir = '/tmp/uploads' } = {}) {
  let seq = 0;
  const dialogs = new Map(); // id -> puppeteer Dialog
  const picks = new Map(); // id -> { page, pid }
  const choosers = new Map(); // id -> { cdp, backendNodeId }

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
    if (m.type !== 'pick') return;
    const id = `p${++seq}`;
    picks.set(id, { page: tabs.entryOf(tabId)?.page, pid: m.pid });
    const { pid, ...rest } = m;
    emit({ ...rest, id });
  });

  return {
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
}
