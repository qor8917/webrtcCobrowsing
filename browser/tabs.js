import { toUrl } from './url.js';
import { INJECT_SRC } from './inject.js';

// Tabs of the shared browser. Every page goes through register() exactly once, whether we opened
// it (newTab) or the site did (window.open); the agent owns the tab list and broadcasts it.
export class Tabs {
  static async create(browser, opts) {
    const t = new Tabs(browser, opts);
    const bc = await browser.target().createCDPSession();
    await bc.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    browser.on('targetcreated', async target => {
      if (target.type() !== 'page') return;
      const page = await target.page().catch(() => null);
      if (page) t.#adopt(page).catch(e => console.error('adopt', e.message));
    });
    const [first] = await browser.pages();
    await t.#adopt(first);
    await t.go(t.startUrl);
    return t;
  }

  // ua, platform, langs, tz, uaData: the customer's device, so every tab looks like their browser (deviceInfo in web/lib.js)
  constructor(browser, { width, height, ua, platform, langs, tz, uaData, startUrl, maxTabs = 5, emit }) {
    Object.assign(this, { browser, width, height, ua, platform, langs, tz, uaData, startUrl, maxTabs, emit });
    this.geo = null; // the customer's position, once they allowed a site to read it (natives.js)
    this.entries = new Map(); // id -> { id, page, cdp, title }
    this.registering = new Map(); // page -> Promise<entry>
    this.reserved = 0;
    this.seq = 0;
    this.activeId = null;
    this.hooks = [];
    this.pageHandlers = [];
  }

  onPageRegistered(fn) {
    this.hooks.push(fn);
    for (const e of this.entries.values()) fn(e); // pages registered before the hook (the first tab)
  }
  onPageMessage(fn) { this.pageHandlers.push(fn); }

  async newTab(url = this.startUrl) {
    if (this.entries.size + this.reserved >= this.maxTabs) return this.#tooMany();
    this.reserved++; // counted synchronously so concurrent "+" presses can't overshoot
    let entry;
    try { entry = await this.#register(await this.browser.newPage()); } finally { this.reserved--; }
    await this.activate(entry.id);
    await this.#goto(entry.page, url);
    return entry.id;
  }

  async close(id) {
    const e = this.entries.get(id);
    if (!e) return;
    // kiosk Chrome exits when its last tab closes, so open the replacement first
    if (this.entries.size === 1) await this.newTab();
    this.#forget(e);
    await e.page.close({ runBeforeUnload: false }).catch(() => {});
  }

  async activate(id) {
    const e = this.entries.get(id);
    if (!e) return;
    this.activeId = id;
    await e.page.bringToFront();
    this.#emitState();
    this.#rescan(e);
  }

  go(input) { return this.#goto(this.activePage(), toUrl(input)); }
  back() { return this.activePage().goBack({ waitUntil: 'domcontentloaded' }).catch(() => null); }
  forward() { return this.activePage().goForward({ waitUntil: 'domcontentloaded' }).catch(() => null); }
  reload() { return this.activePage().reload({ waitUntil: 'domcontentloaded' }).catch(() => null); }

  async setViewport(width, height) {
    Object.assign(this, { width, height });
    await Promise.all([...this.entries.values()].map(e => this.#emulate(e.cdp)));
  }

  activeEntry() { return this.entries.get(this.activeId); }
  activePage() { return this.activeEntry().page; }
  activeCdp() { return this.activeEntry().cdp; }
  entryOf(id) { return this.entries.get(id); }

  state() {
    return {
      tabs: [...this.entries.values()].map(e => ({ id: e.id, title: e.title, url: e.page.url() })),
      activeId: this.activeId,
    };
  }

  resync() {
    this.#emitState();
    if (this.activeEntry()) this.#rescan(this.activeEntry());
  }

  #rescan(e) { e.page.evaluate('window.__cbRescan && window.__cbRescan()').catch(() => {}); }

  // editables/focus/clipboard only matter for the visible tab; other page messages go to registered handlers
  #onPageEvent(id, json) {
    let m; try { m = JSON.parse(json); } catch { return; }
    if (['editables', 'focus', 'clipboard'].includes(m.type)) { if (id === this.activeId) this.emit(m); return; }
    for (const h of this.pageHandlers) h(id, m);
  }

  // pages the site opened: register, enforce the cap, focus the new tab
  async #adopt(page) {
    const known = this.registering.has(page);
    const e = await this.#register(page);
    if (known) return;
    if (this.entries.size > this.maxTabs) {
      this.#forget(e);
      await page.close({ runBeforeUnload: false }).catch(() => {});
      return this.#tooMany();
    }
    await this.activate(e.id);
  }

  #register(page) {
    if (!this.registering.has(page)) this.registering.set(page, this.#setup(page));
    return this.registering.get(page);
  }

  async #setup(page) {
    const e = { id: `t${++this.seq}`, page, title: '' };
    e.cdp = await page.createCDPSession();
    await this.#emulate(e.cdp);
    // a Safari customer has no navigator.userAgentData; an overridden UA leaves an empty one behind, so drop it
    if (this.ua && !this.uaData) await page.evaluateOnNewDocument('delete Navigator.prototype.userAgentData');
    await page.exposeFunction('__cbEmit', json => this.#onPageEvent(e.id, json));
    await page.evaluateOnNewDocument(INJECT_SRC);
    page.evaluate(INJECT_SRC).catch(() => {}); // the document already loading (window.open) missed evaluateOnNewDocument
    this.entries.set(e.id, e);
    const refresh = async () => {
      e.title = await page.title().catch(() => e.title);
      this.#emitState();
    };
    page.on('framenavigated', f => { if (f === page.mainFrame()) refresh(); });
    page.on('load', refresh);
    page.on('close', () => this.#forget(e));
    for (const h of this.hooks) await h(e);
    return e;
  }

  #forget(e) {
    if (!this.entries.delete(e.id)) return;
    if (this.activeId === e.id) {
      const next = [...this.entries.keys()].at(-1);
      if (next) this.activate(next); else this.activeId = null;
    } else this.#emitState();
  }

  #emulate(cdp) {
    return Promise.all([
      cdp.send('Emulation.setDeviceMetricsOverride', { width: this.width, height: this.height, deviceScaleFactor: 0, mobile: true }),
      cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }),
      // Chrome was launched before the customer was known (warm pool), so their identity goes on every tab here.
      // Without uaData (Safari) Chrome sends no Sec-CH-UA headers, as Safari doesn't.
      this.ua && cdp.send('Emulation.setUserAgentOverride', { userAgent: this.ua,
        ...(this.platform && { platform: this.platform }),
        ...(this.langs?.length && { acceptLanguage: this.langs.join(',') }),
        ...(this.uaData && { userAgentMetadata: this.uaData }) }).catch(e => console.error('ua override', e.message)),
      this.tz && cdp.send('Emulation.setTimezoneOverride', { timezoneId: this.tz }).catch(e => console.error('tz', e.message)),
      this.langs?.length && cdp.send('Emulation.setLocaleOverride', { locale: this.langs[0] }).catch(e => console.error('locale', e.message)),
      this.geo && cdp.send('Emulation.setGeolocationOverride', this.geo).catch(() => {}),
    ]);
  }

  async setGeo(geo) {
    this.geo = geo;
    await Promise.all([...this.entries.values()].map(e => e.cdp.send('Emulation.setGeolocationOverride', geo).catch(() => {})));
  }

  async #goto(page, url) {
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }); }
    catch (err) { console.error('goto', url, err.message); }
  }

  #tooMany() {
    this.emit({ type: 'notice', text: '탭은 최대 5개까지 열 수 있어요' });
    return null;
  }

  #emitState() { this.emit({ type: 'state', ...this.state() }); }
}
