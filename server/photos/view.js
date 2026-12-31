// What the two people in a call look at together: a question becomes conditions (ai.js), those a list of photos
// (search.js), and both screens get the same one. Nobody waits here: a call's messages go on while the model thinks.
// Nothing of a question, a name or a memo is logged.
import { search } from './search.js';
import { labelOf, todayInSeoul } from './when.js';

const PAGE = 12;
// Before a question is put to the model, or its own 20 seconds would run out meanwhile: loading it takes 40 s, and a
// photo being analysed as the call starts up to 20.
const READY_MS = 60_000;
const LOADED_MS = 25 * 60_000; // it is unloaded after half an hour without use (ai.js KEEP_ALIVE)
const KINDS = ['cats', 'actions', 'postures', 'words'];
const ROLES = ['agent', 'customer'];
const NOTHING = { searching: false, query: null, today: null, exact: false, ids: [], shown: 0, open: null };

const chipsOf = (query, today) => [
  ...KINDS.flatMap(kind => query[kind].map(v => ({ key: `${kind}:${v}`, label: v }))),
  ...query.when ? [{ key: 'when', label: labelOf(query.when, today) }] : [],
];
const without = (query, key) => ({
  ...Object.fromEntries(KINDS.map(kind => [kind, query[kind].filter(v => `${kind}:${v}` !== key)])),
  when: key === 'when' ? null : query.when,
});
const within = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('ollama not ready')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
// ai.js writes its errors without what was asked; any other may quote it
const codeOf = e => (/^ollama /.test(e.message) ? e.message : e.code ?? 'error');

// Made before the photos are opened, because the rooms need it and the photos need the rooms: until open() there is
// no such thing in any call. The room is that of rooms.js.
export function createPhotoView({ now = Date.now, readyMs = READY_MS } = {}) {
  let parts = null; // { store, ai, idle(): the photo being analysed is done }
  let loading = null, used = -Infinity; // the model
  let queue = Promise.resolve(); // it answers one at a time: a second question would spend its time waiting

  const viewOf = room => room.photos ??= { owner: false, together: false, turn: 0, ...NOTHING };
  // the agent of the moment has to be the owner; one who is only cut off still is
  const isOn = room => Boolean(parts && room.photos?.together && room.photos.owner && (room.conns.agent?.isOwner ?? true));
  const isSharing = room => Boolean(room.share || room.screen?.agent || room.screen?.customer);

  const send = (conn, msg) => { if (conn) conn.send(JSON.stringify(msg)); };
  // another agent in the owner's place is told nothing
  const tell = (room, msg) => { for (const role of ROLES) if (role === 'customer' || room.conns.agent?.isOwner) send(room.conns[role], msg); };

  // A photo removed meanwhile makes room for the next one
  function result(view) {
    const items = [];
    while (items.length < view.shown && items.length < view.ids.length) {
      const photo = parts.store.get(view.ids[items.length]);
      if (photo) items.push({ id: photo.id, takenOn: photo.takenOn });
      else view.ids.splice(items.length, 1);
    }
    if (!items.some(i => i.id === view.open)) view.open = null;
    return { type: 'photo-result', exact: view.exact, chips: chipsOf(view.query, view.today), items, more: view.ids.length > view.shown, open: view.open };
  }
  // the result ends the wait on their screens: while another question is being looked for, they are told again
  function show(room, to = msg => tell(room, msg)) {
    const view = room.photos;
    if (view.query) to(result(view));
    if (view.searching) to({ type: 'photo-busy' });
  }
  function clear(room) {
    const view = room.photos;
    if (!view || (!view.query && !view.searching)) return;
    Object.assign(view, NOTHING, { turn: view.turn + 1 }); // an answer still on its way finds another turn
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

  async function answer(room, turn, text) {
    const view = room.photos, started = now();
    const isStale = () => view.turn !== turn;
    if (isStale()) return;
    try {
      await within(Promise.all([warm(), parts.idle()]), readyMs);
      if (isStale()) return;
      const query = await parts.ai.understand(text, parts.store.cats());
      used = now();
      if (isStale()) return;
      find(view, query, todayInSeoul(now()));
      view.searching = false;
      show(room);
      console.log(`photos found ${view.ids.length} in ${now() - started}ms`);
    } catch (e) {
      used = -Infinity; // perhaps not loaded after all
      console.log(`photo question failed ${now() - started}ms ${codeOf(e)}`);
      if (isStale()) return;
      view.searching = false; // what they had before stays
      tell(room, { type: 'photo-error', reason: 'down' });
    }
  }

  function ask(room, conn, text) {
    const view = room.photos;
    if (isSharing(room)) return send(conn, { type: 'photo-error', reason: 'sharing' });
    if (view.searching) return send(conn, { type: 'photo-error', reason: 'busy' });
    if (parts.store.isEmpty()) return tell(room, { type: 'photo-error', reason: 'empty' });
    const turn = ++view.turn;
    view.searching = true;
    tell(room, { type: 'photo-busy' });
    queue = queue.then(() => answer(room, turn, text)).catch(e => console.error('photos', codeOf(e)));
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
      if (view.ids.length <= view.shown) return;
      view.shown += PAGE;
    } else if (msg.type === 'photo-open') {
      if (msg.id !== null && !isShown(view, msg.id)) return;
      view.open = msg.id;
    } else return;
    show(room);
  }
  const isShown = (view, id) => { const at = view.ids.indexOf(id); return at >= 0 && at < view.shown; };

  return {
    open(given) { parts = given; },
    // someone came in, or back; together: both are in the room now, one perhaps only cut off for the moment
    joined(room, conn, together) {
      const view = viewOf(room);
      if (room.conns.agent) {
        view.owner = Boolean(room.conns.agent.isOwner);
        if (!view.owner) clear(room);
      }
      view.together = together;
      if (!isOn(room)) return;
      tell(room, { type: 'photo-ready' });
      // their page may still show what was closed while they were away
      if (!view.query && !view.searching) send(conn, { type: 'photo-closed' });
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
      try { act(room, conn, msg); } catch (e) {
        console.error('photos', codeOf(e));
        tell(room, { type: 'photo-error', reason: 'down' });
      }
    },
    // may the customer of this room have the picture: one that has been shown to them, and only as long as it is
    shows: (room, id) => isOn(room) && Boolean(room.photos.query) && isShown(room.photos, id) && Boolean(parts.store.get(id)),
  };
}
