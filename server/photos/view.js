// What the two people in a call look at together: a question becomes conditions (ai.js), those a list of photos
// (search.js), and both screens get the same one. Nobody waits here: a call's messages go on while the model thinks.
// Nothing of a question, a name or a memo is logged.
import { search } from './search.js';
import { labelOf, todayInSeoul } from './when.js';

const PAGE = 12;
const MOST = 240; // of one result: every message about it sends all that is shown, to both
// From the moment of asking, whatever it waits for: loading the model takes 40 s, a photo being analysed as the call
// starts up to 20, and the answer up to 20 more.
const WAIT_MS = 80_000;
// Photo messages of one connection: more than anyone taps. What is over it is dropped without a word
const BURST = 30, PER_SECOND = 10;
const LOADED_MS = 25 * 60_000; // it is unloaded after half an hour without use (ai.js KEEP_ALIVE)
const KINDS = ['cats', 'actions', 'postures', 'words'];
const ROLES = ['agent', 'customer'];
const NOTHING = { question: null, query: null, today: null, exact: false, ids: [], shown: 0, open: null };

const chipsOf = (query, today) => [
  ...KINDS.flatMap(kind => query[kind].map(v => ({ key: `${kind}:${v}`, label: v }))),
  ...query.when ? [{ key: 'when', label: labelOf(query.when, today) }] : [],
];
const without = (query, key) => ({
  ...Object.fromEntries(KINDS.map(kind => [kind, query[kind].filter(v => `${kind}:${v}` !== key)])),
  when: key === 'when' ? null : query.when,
});
// the promise, or the reason of the signal if that comes first
const unless = (signal, promise) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  promise.then(resolve, reject);
  if (signal.aborted) reject(signal.reason);
});
// ai.js writes its errors without what was asked; any other may quote it
const codeOf = e => (/^ollama /.test(e.message) ? e.message : e.code ?? 'error');

// Made before the photos are opened, because the rooms need it and the photos need the rooms: until open() there is
// no such thing in any call. The room is that of rooms.js.
export function createPhotoView({ now = Date.now, waitMs = WAIT_MS } = {}) {
  let parts = null; // { store, ai, idle(): the photo being analysed is done }
  let loading = null, used = -Infinity; // the model
  // It answers one at a time: a second question would spend the model's own time limit waiting. A room has one at most:
  // a new one is taken only when the one before is answered or closed, and that one leaves the line at once.
  let isBusy = false;
  const line = [];
  const budgets = new WeakMap(); // by connection

  const viewOf = room => room.photos ??= { owner: false, wasOwner: false, together: false, ...NOTHING };
  // the agent of the moment has to be the owner; one who is only cut off still is
  const isOn = room => Boolean(parts && room.photos?.together && room.photos.owner && (room.conns.agent?.isOwner ?? true));
  const isSharing = room => Boolean(room.share || room.screen?.agent || room.screen?.customer);

  const send = (conn, msg) => { if (conn) conn.send(JSON.stringify(msg)); };
  // another agent in the owner's place is told nothing
  const tell = (room, msg) => { for (const role of ROLES) if (role === 'customer' || room.conns.agent?.isOwner) send(room.conns[role], msg); };

  const hasMore = view => view.shown < MOST && view.ids.length > view.shown;
  // A photo removed meanwhile makes room for the next one
  function result(view) {
    let ids, days;
    do {
      ids = view.ids.slice(0, view.shown);
      days = new Map(parts.store.days(ids).map(p => [p.id, p.takenOn]));
      if (days.size < ids.length) view.ids = [...ids.filter(id => days.has(id)), ...view.ids.slice(ids.length)];
    } while (days.size < ids.length);
    const items = ids.map(id => ({ id, takenOn: days.get(id) }));
    if (!items.some(i => i.id === view.open)) view.open = null;
    return { type: 'photo-result', exact: view.exact, chips: chipsOf(view.query, view.today), items, more: hasMore(view), open: view.open,
      ...view.shown >= MOST && view.ids.length > MOST && { tooMany: true } };
  }
  // the result ends the wait on their screens: while another question is being looked for, they are told again
  function show(room, to = msg => tell(room, msg)) {
    const view = room.photos;
    if (view.query) to(result(view));
    if (view.question) to({ type: 'photo-busy' });
  }
  function clear(room) {
    const view = room.photos;
    if (!view || (!view.query && !view.question)) return;
    view.question?.stop.abort(new Error('closed')); // the model is free for the next one
    Object.assign(view, NOTHING);
    tell(room, { type: 'photo-closed' });
  }
  function find(view, query, today) {
    const { exact, ids } = search(parts.store.all(), query, today);
    Object.assign(view, { query, today, exact, ids, shown: PAGE, open: null });
  }

  function warm() {
    if (now() - used < LOADED_MS) return Promise.resolve();
    return loading ??= parts.ai.warm().then(() => { used = now(); }).finally(() => { loading = null; });
  }

  function myTurn(signal) {
    if (!isBusy) { isBusy = true; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      line.push(resolve);
      signal.addEventListener('abort', () => {
        const at = line.indexOf(resolve);
        if (at < 0) return; // it is its turn already
        line.splice(at, 1);
        reject(signal.reason);
      }, { once: true });
    });
  }
  function nextTurn() {
    const next = line.shift();
    if (next) next(); else isBusy = false;
  }

  async function answer(room, question) {
    const view = room.photos, { text, started, stop } = question, { signal } = stop;
    const timer = setTimeout(() => stop.abort(new Error('ollama timeout')), waitMs);
    let isMine = false;
    // closed, or another agent is just taking the owner's place
    const isOver = () => {
      if (view.question !== question) return true;
      if (isOn(room)) return false;
      clear(room);
      return true;
    };
    try {
      await myTurn(signal);
      isMine = true;
      await unless(signal, Promise.all([warm(), parts.idle()]));
      const query = await unless(signal, parts.ai.understand(text, parts.store.cats(), { signal }));
      used = now();
      if (isOver()) return;
      find(view, query, todayInSeoul(now()));
      view.question = null;
      show(room);
      console.log(`photos found ${view.ids.length} in ${now() - started}ms`);
    } catch (e) {
      if (view.question !== question) return; // closed: nobody waits for it, and nothing is wrong
      used = -Infinity; // perhaps not loaded after all
      console.log(`photo question failed ${now() - started}ms ${codeOf(e)}`);
      if (isOver()) return;
      view.question = null; // what they had before stays
      tell(room, { type: 'photo-error', reason: 'down' });
    } finally {
      clearTimeout(timer);
      if (isMine) nextTurn();
    }
  }

  function ask(room, conn, text) {
    const view = room.photos;
    if (isSharing(room)) return send(conn, { type: 'photo-error', reason: 'sharing' });
    if (view.question) return send(conn, { type: 'photo-error', reason: 'busy' });
    if (parts.store.isEmpty()) return tell(room, { type: 'photo-error', reason: 'empty' });
    const question = view.question = { text, started: now(), stop: new AbortController() };
    tell(room, { type: 'photo-busy' });
    answer(room, question).catch(e => console.error('photos', codeOf(e)));
  }

  function act(room, conn, msg) {
    const view = room.photos;
    if (msg.type === 'photo-ask') return ask(room, conn, msg.text.trim());
    if (msg.type === 'photo-close') return clear(room);
    if (!view.query) return;
    if (msg.type === 'photo-drop') {
      if (!chipsOf(view.query, view.today).some(chip => chip.key === msg.key)) return; // both pressed the same one
      find(view, without(view.query, msg.key), view.today);
    } else if (msg.type === 'photo-more') {
      if (!hasMore(view)) return;
      view.shown = Math.min(view.shown + PAGE, MOST);
    } else if (msg.type === 'photo-open') {
      if (msg.id === view.open || (msg.id !== null && !isShown(view, msg.id))) return;
      view.open = msg.id;
    } else return;
    show(room);
  }
  const isShown = (view, id) => { const at = view.ids.indexOf(id); return at >= 0 && at < view.shown; };

  function isTooMuch(conn) {
    const t = now(), before = budgets.get(conn) ?? { left: BURST, t };
    const left = Math.min(BURST, before.left + Math.max(0, t - before.t) / 1000 * PER_SECOND);
    budgets.set(conn, { left: left < 1 ? left : left - 1, t });
    return left < 1;
  }

  return {
    open(given) { parts = given; },
    // someone came in, or back; together: both are in the room now, one perhaps only cut off for the moment
    joined(room, conn, together) {
      const view = viewOf(room);
      if (room.conns.agent) {
        view.owner = Boolean(room.conns.agent.isOwner);
        view.wasOwner ||= view.owner;
        if (!view.owner) clear(room);
      }
      // another agent took the place: the customer's button goes, also if they were cut off just then
      if (!view.owner && view.wasOwner) send(room.conns.customer, { type: 'photo-off' });
      view.together = together;
      if (!isOn(room)) return;
      tell(room, { type: 'photo-ready' });
      // their page may still show what was closed while they were away
      if (!view.query && !view.question) send(conn, { type: 'photo-closed' });
      show(room, msg => send(conn, msg));
      warm().catch(() => {}); // a question tries again, and says so
    },
    // gone for good, not only cut off
    left(room, role) {
      clear(room);
      if (!room.photos) return;
      room.photos.together = false;
      if (role === 'agent') room.photos.owner = false;
    },
    // one big picture at a time
    shared: clear,
    onMessage(room, conn, msg) {
      if (!isOn(room) || (conn.role === 'agent' && !conn.isOwner)) return;
      if (msg.type !== 'photo-close' && isTooMuch(conn)) return; // closing costs nothing, and has to work
      try { act(room, conn, msg); } catch (e) {
        console.error('photos', codeOf(e));
        tell(room, { type: 'photo-error', reason: 'down' });
      }
    },
    // may the customer of this room have the picture: one that has been shown to them, and only as long as it is
    shows: (room, id) => isOn(room) && Boolean(room.photos.query) && isShown(room.photos, id) && Boolean(parts.store.get(id)),
  };
}
