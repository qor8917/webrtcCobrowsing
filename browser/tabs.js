import { INJECT_SRC } from './inject.js';

// The pages of the shared browser. People open, switch and close tabs in Chrome's own window; here every page gets the
// customer's identity and our script (inject.js), and we follow which one is in front.
const TOOLBAR = 87; // px: Chrome's tab strip + address bar row
export class Tabs {
  static async create(browser, opts) {
    const t = new Tabs(browser, opts);
    t.cdp = await browser.target().createCDPSession();
    await t.cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    // a page nobody sees, to fill the clipboard (needs a secure page that counts as focused) and to set Chrome's zoom:
    // of the pages that may, chrome://settings crashes Chrome when hidden
    const { targetId } = await t.cdp.send('Target.createTarget', { url: 'chrome://password-manager/passwords', hidden: true });
    const helper = await browser.waitForTarget(x => x._targetId === targetId, { timeout: 5000 });
    t.helper = await helper.createCDPSession();
    await t.helper.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await t.#setZoom();
    await t.#holdPopups();
    browser.on('targetcreated', async target => {
      if (target.type() !== 'page') return;
      const page = await target.page().catch(() => null);
      if (page) t.#adopt(page).catch(e => console.error('adopt', e.message));
    });
    const [first] = await browser.pages();
    await t.#adopt(first);
    await first.goto(t.startUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(e => console.error('goto', t.startUrl, e.message));
    await first.bringToFront(); // a new window starts with the address bar focused
    return t;
  }

  // width, height, zoom: the screen (compositor.js screenSize). ua, platform, langs, tz, uaData: the customer's device, so
  // every tab looks like their browser (deviceInfo in web/lib.js)
  constructor(browser, { width, height, zoom = 1, ua, platform, langs, tz, uaData, startUrl, maxTabs = 5, emit }) {
    Object.assign(this, { browser, width, height, zoom, ua, platform, langs, tz, uaData, startUrl, maxTabs, emit });
    this.geo = null; // the customer's position, once they allowed a site to read it (natives.js)
    this.entries = new Map(); // id -> { id, page, cdp }
    this.registering = new Map(); // page -> Promise<entry>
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

  setSize({ width, height, zoom }) {
    Object.assign(this, { width, height, zoom });
    this.#setZoom();
    for (const e of this.entries.values()) this.#metrics(e);
  }
  activePage() { return this.entries.get(this.activeId)?.page; }
  entryOf(id) { return this.entries.get(id); }

  resync() { this.activePage()?.evaluate('window.__cbRescan && window.__cbRescan()').catch(() => {}); }

  // The page that has the keyboard, or null: Chrome's own UI has it (address bar, menu, an alert). A page stopped by an
  // alert can't answer, hence the time limit.
  focused() {
    return new Promise(resolve => {
      const asked = [...this.entries.values()].map(e => e.page.evaluate('document.hasFocus()').then(yes => { if (yes) resolve(e); }, () => {}));
      Promise.all(asked).then(() => resolve(null));
      setTimeout(() => resolve(null), 300);
    });
  }

  // Chrome's default zoom, for every page there is and will be. Its lists (<select>, suggestions) open in the right place
  // with it; with the scale of setDeviceMetricsOverride they don't. The API is there once the helper page has loaded.
  #setZoom() {
    return this.helper.send('Runtime.evaluate', { awaitPromise: true, expression: `(async () => {
      for (let i = 0; i < 100 && !window.chrome?.settingsPrivate; i++) await new Promise(r => setTimeout(r, 20));
      await new Promise(r => chrome.settingsPrivate.setDefaultZoom(${this.zoom}, r));
    })()` }).then(r => { if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); }).catch(e => console.error('zoom', e.message));
  }

  copy(text) {
    return this.helper.send('Runtime.evaluate', { userGesture: true, awaitPromise: true, expression: `navigator.clipboard.writeText(${JSON.stringify(text)})` });
  }

  #onPageEvent(id, json) {
    let m; try { m = JSON.parse(json); } catch { return; }
    if (m.type === 'active') { this.activeId = id; return; }
    if (m.type === 'layout') { const e = this.entries.get(id); if (e && e.phone !== m.phone) { e.phone = m.phone; this.#metrics(e); } return; }
    // these only matter for the page in front; other page messages go to registered handlers
    if (m.type === 'editables') { if (id === this.activeId) this.emit({ type: 'editables', items: this.#onScreen(this.entries.get(id), m) }); return; }
    if (['focus', 'clipboard'].includes(m.type)) { if (id === this.activeId) this.emit(m); return; }
    for (const h of this.pageHandlers) h(id, m);
  }

  // Page fractions -> screen fractions: the page fills the window below Chrome's own bars. The address bar is a field
  // too, so that a tap on it opens the phone's keyboard; a site's popup window has none.
  #onScreen(e, { items, viewH }) {
    const top = this.height - viewH, scale = viewH / this.height;
    if (e && e.top !== top && top > 0 && top < 200) { e.top = top; this.#metrics(e); }
    const fields = items.map(i => ({ ...i, y: top / this.height + i.y * scale, h: i.h * scale }));
    if (top >= TOOLBAR - 5) fields.unshift({ inputType: 'address', value: '', x: 115 / this.width, w: (this.width - 250) / this.width, y: 44 / this.height, h: 40 / this.height });
    return fields;
  }

  // pages the site or the people opened: register and enforce the cap
  async #adopt(page) {
    const known = this.registering.has(page);
    const e = await this.#register(page);
    if (known) return;
    if (this.entries.size > this.maxTabs) {
      this.entries.delete(e.id);
      await page.close({ runBeforeUnload: false }).catch(() => {});
      this.emit({ type: 'notice', text: `탭은 최대 ${this.maxTabs}개까지 열 수 있어요` });
      return;
    }
    if (await page.evaluate('!document.hidden').catch(() => false)) { this.activeId = e.id; this.resync(); }
  }

  #register(page) {
    if (!this.registering.has(page)) this.registering.set(page, this.#setup(page));
    return this.registering.get(page);
  }

  async #setup(page) {
    const e = { id: `t${++this.seq}`, page, top: TOOLBAR, phone: true };
    e.cdp = await page.createCDPSession();
    await this.#emulate(e);
    await page.exposeFunction('__cbEmit', json => this.#onPageEvent(e.id, json));
    await page.evaluateOnNewDocument(INJECT_SRC);
    page.evaluate(INJECT_SRC).catch(() => {}); // the document already loading (window.open) missed evaluateOnNewDocument
    this.entries.set(e.id, e);
    page.on('close', () => {
      this.entries.delete(e.id);
      if (this.activeId === e.id) this.activeId = [...this.entries.keys()].at(-1) ?? null; // until the page now in front reports
    });
    for (const h of this.hooks) await h(e);
    return e;
  }

  // size 0 = the real window's. mobile: as on a phone, a site without a phone layout is laid out 980px wide and shown
  // whole; Chrome ignores the zoom then, so only for those sites. positionY: with this override Chrome takes the
  // page to start at the top of the screen and would open <select> lists that much too high.
  #metrics(e) {
    return e.cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 0, mobile: !e.phone,
      screenWidth: this.width, screenHeight: this.height, positionX: 0, positionY: e.top }).catch(err => console.error('metrics', err.message));
  }

  // A site's popup (a login, a payment) sends its first request before #adopt gets to it, so Chrome holds every new page
  // until the customer's identity is on it. This session lets go once the tab's own (#setup) has taken over.
  async #holdPopups() {
    this.cdp.on('sessionattached', async cdp => {
      await this.#sendUA(cdp); // only this: Chrome takes a time zone and a language from one session at a time
      await cdp.send('Runtime.runIfWaitingForDebugger').catch(() => {});
      const { targetInfo } = await cdp.send('Target.getTargetInfo').catch(() => ({}));
      const end = Date.now() + 10000;
      while (targetInfo && cdp.connection() && Date.now() < end && ![...this.entries.values()].some(e => e.page.target()._targetId === targetInfo.targetId)) await new Promise(r => setTimeout(r, 50));
      await cdp.detach().catch(() => {});
    });
    await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] });
  }

  // Chrome was launched before the customer was known (warm pool), so their identity goes on every tab here.
  async #identify(e) {
    // a Safari customer has no navigator.userAgentData; an overridden UA leaves an empty one behind, so drop it
    const noHints = Boolean(this.ua && !this.uaData);
    if (noHints && !e.noHints) e.noHints = (await e.page.evaluateOnNewDocument('delete Navigator.prototype.userAgentData')).identifier;
    else if (!noHints && e.noHints) { await e.page.removeScriptToEvaluateOnNewDocument(e.noHints); e.noHints = null; }
    const { cdp } = e;
    await Promise.all([
      this.#sendUA(cdp),
      this.tz && cdp.send('Emulation.setTimezoneOverride', { timezoneId: this.tz }).catch(e => console.error('tz', e.message)),
      this.langs?.length && cdp.send('Emulation.setLocaleOverride', { locale: this.langs[0] }).catch(e => console.error('locale', e.message)),
    ]);
  }

  // No ua: no customer yet, Chrome says what it is. Without uaData (Safari) it sends no Sec-CH-UA headers, as Safari doesn't.
  async #sendUA(cdp) {
    if (!this.ua) return;
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: this.ua,
      ...(this.platform && { platform: this.platform }),
      ...(this.langs?.length && { acceptLanguage: this.langs.join(',') }),
      ...(this.uaData && { userAgentMetadata: this.uaData }) }).catch(e => console.error('ua override', e.message));
  }

  // Another customer's device. Pages already open are not reloaded (someone may be typing): it counts from the next one.
  async setIdentity({ ua, platform, langs, tz, uaData }) {
    Object.assign(this, { ua, platform, langs, tz, uaData });
    await Promise.all([...this.entries.values()].map(e => this.#identify(e)));
  }

  #emulate(e) {
    const { cdp } = e;
    return Promise.all([
      this.#identify(e),
      this.#metrics(e),
      cdp.send('Emulation.setScrollbarsHidden', { hidden: true }), // a phone's take no room
      cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }),
      this.geo && cdp.send('Emulation.setGeolocationOverride', this.geo).catch(() => {}),
    ]);
  }

  async setGeo(geo) {
    this.geo = geo;
    await Promise.all([...this.entries.values()].map(e => e.cdp.send('Emulation.setGeolocationOverride', geo).catch(() => {})));
  }
}
