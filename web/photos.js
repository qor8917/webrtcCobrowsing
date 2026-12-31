// What the photo page needs besides its own buttons (server/photos/http.js answers it).

const MAX_UPLOAD = 30 * 1024 * 1024;
const MB_SAID = '30MB';

const WHY = {
  'not-image': '열 수 없는 사진이에요. JPG, PNG, WebP, HEIC 사진만 올릴 수 있어요',
  'too-big': `${MB_SAID}보다 커서 올릴 수 없어요`,
  'too-many-pixels': '사진의 가로세로가 너무 커요(5천만 화소까지). 작게 줄여 저장한 사진을 올려 주세요',
  busy: 'PC가 바빠서 처리하지 못했어요. 잠시 뒤에 다시 해 주세요',
  'too-heavy': '사진을 바꾸는 데 너무 오래 걸렸어요. 더 작게 저장한 사진을 올려 주세요',
  'disk-full': 'PC의 저장 공간이 모자라요. 공간을 비운 뒤에 다시 해 주세요',
  'no-cats': '먼저 고양이를 등록해 주세요',
  unavailable: 'PC의 사진 저장소에 문제가 있어요. 잠시 뒤에 다시 해 주세요',
  network: '서버에 연결할 수 없어요. 인터넷 연결을 확인하고 다시 해 주세요',
  login: '로그인이 풀렸어요. 다시 로그인해 주세요',
  owner: '사진 주인만 쓸 수 있어요',
  bad: '저장하지 못했어요. 적은 내용을 확인해 주세요',
  edited: '직접 고친 메모는 AI가 다시 쓰지 않아요',
  gone: '이미 지운 사진이에요',
  empty: '빈 파일이에요',
  unreadable: '폰에서 이 파일을 읽을 수 없어요. 사진을 다시 골라 주세요',
  'cats-changed': '다른 기기에서 고양이가 바뀌었어요. 확인하고 한 번 더 눌러 주세요',
};
export const why = e => WHY[e.error] ?? (e instanceof TypeError || e.name === 'TimeoutError' ? WHY.network : '잠시 뒤에 다시 해 주세요');

// these would meet every other photo too
const FOR_ALL = ['disk-full', 'no-cats', 'unavailable', 'login', 'owner'];
const BY_STATUS = { 401: 'login', 403: 'owner', 404: 'gone', 413: 'too-big', 415: 'not-image', 503: 'unavailable', 507: 'disk-full' };

// An answer's body, or an error that carries the server's word for it. busy: the same may be asked again in a while
export async function answerOf(r) {
  let body;
  try { body = await r.json(); } catch {
    if (r.ok) throw new TypeError('answer cut off'); // the network, not a success
    body = {};
  }
  if (r.ok) return body;
  const error = body.error ?? BY_STATUS[r.status];
  throw Object.assign(new Error(error), { error, status: r.status, busy: r.status === 429 || (r.status === 503 && (error === 'busy' || error === 'too-heavy')), stop: FOR_ALL.includes(error) });
}

const sleep = ms => new Promise(f => setTimeout(f, ms));

// The server works on one upload at a time: told so (429), ask again by ourselves for as long as that takes, since
// another device may be sending many. A 503 busy or too-heavy gets a few tries only
const TRIES = 3;
export async function patiently(ask, { wait = sleep, onBusy = () => {} } = {}) {
  for (let again = 0; ;) {
    try { return await ask(); } catch (e) {
      if (!e.busy || (e.status === 503 && ++again > TRIES)) throw e;
      onBusy();
      await wait(e.status === 429 ? 1000 : 5000);
    }
  }
}

// The cat form's save. Which cats are known is taken now, with the cats sent: a poll during the wait for our turn must
// not vouch for a cat this list does not have, or the server would take its absence for its removal
export function saveCatList(ask, cats, base, options) {
  const body = { cats, known: base.map(c => c.id) };
  return patiently(() => ask(body), options);
}

// Which answers are older than the last change made here: asked() gives a check to make when the answer is in
export function ownChanges() {
  let made = 0;
  return { changed: () => { made++; }, asked: () => { const then = made; return () => then === made; } };
}

// no other try will get these up
export const hopeless = e => ['not-image', 'too-big', 'too-many-pixels', 'empty', 'unreadable'].includes(e.error);

// ms, or less: at once when the device says it is on the network again
export const pause = (ms, events = globalThis) => new Promise(done => {
  const end = () => { clearTimeout(timer); events.removeEventListener?.('online', end); done(); };
  const timer = setTimeout(end, ms);
  events.addEventListener?.('online', end);
});

const tooBig = file => { if (file.size > MAX_UPLOAD) throw Object.assign(new Error('too-big'), { error: 'too-big' }); }; // the server would hang up, which says nothing
// a phone may take back a file it handed over (moved, in the cloud, permission gone)
const readable = async read => { try { return await read(); } catch { throw Object.assign(new Error('unreadable'), { error: 'unreadable' }); } };
const lostOnTheWay = e => e instanceof TypeError || e.name === 'TimeoutError' || e.name === 'AbortError';
const OFFLINE_MS = 120_000, RETRY_MS = 5000, HUNG_MS = 30_000;

// send(file, sha) -> { id, isNew }. A gap in the network is waited out (onWait(true) while it lasts). reachable(): when
// giving up, whether the server can be asked at all: if not, the other photos are not tried either
export function createSender({ fetch = (...a) => globalThis.fetch(...a), wait = sleep, rest = pause, now = Date.now, onWait = () => {}, reachable = async () => true } = {}) {
  return async (file, sha) => {
    tooBig(file);
    let since = false, waited = 0, sending = false, mayBeThere = false;
    // cut off by the server after 5 minutes: do not wait for an answer that was lost on the way
    const post = async body => {
      sending = Boolean(body);
      const response = await fetch(`/photos/api/upload?sha=${sha}`, { method: 'POST', body, signal: AbortSignal.timeout(6 * 60_000) });
      onWait(false); // the server is there, whatever it says
      return answerOf(response);
    };
    const once = async () => {
      // without the bytes first: a photo the server has, or a busy server, costs no mobile data
      try { return await post(); } catch (e) {
        if (e.error !== 'empty' && e.error !== 'not-image') throw e;
      }
      return post(file);
    };
    for (;;) {
      const asked = now();
      try {
        const answer = await patiently(once, { wait });
        return mayBeThere && !answer.isNew ? { ...answer, isNew: true } : answer;
      } catch (e) {
        if (!lostOnTheWay(e)) throw e;
        mayBeThere ||= sending; // it was ours, should the server turn out to have it
        if (file.slice) await readable(() => file.slice(0, 1).arrayBuffer()); // fetch says the same of a file that is gone
        // a try that hung is waiting too, but no more of it than HUNG_MS: the phone may have slept through it
        if (since) waited += Math.min(now() - asked, HUNG_MS);
        since = true;
        if (waited >= OFFLINE_MS) throw Object.assign(new Error('network'), { error: 'network', stop: !await reachable() });
        onWait(true);
        const from = now();
        await rest(RETRY_MS);
        waited += Math.min(now() - from, RETRY_MS); // a phone asleep has not been waiting
      }
    }
  };
}

export async function hashFile(file) {
  tooBig(file); // before it is read: a long video would fill the memory
  const bytes = await readable(() => file.arrayBuffer());
  const sum = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(sum)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// done: newly stored, skipped: the server had it. An error with stop: the rest is not tried
export async function uploadAll(files, { send, hash, onChange = () => {}, atOnce = 2 }) {
  const all = [...files], result = { done: 0, skipped: 0, failed: [] };
  let next = 0, stopped;
  async function one() {
    while (next < all.length) {
      const file = all[next++];
      let error = stopped;
      if (!error) {
        try {
          if ((await send(file, await hash(file))).isNew) result.done++; else result.skipped++;
        } catch (e) {
          error = e;
          if (e.stop) stopped = e;
        }
      }
      if (error) result.failed.push(file);
      onChange({ total: all.length, done: result.done, skipped: result.skipped, failed: result.failed.length, file, error });
    }
  }
  await Promise.all(Array.from({ length: Math.min(atOnce, all.length) }, one));
  return result;
}

// The server refuses invisible characters, which come along with pasted text. The joiner and the variation selectors
// that emoji are made with stay
export const clean = s => s.replace(/(?![\n\t\r\u200D])[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, '');
export const cleanMemo = memo => ({
  cats: memo.cats.map(c => ({ ...c, face: clean(c.face), note: clean(c.note) })), place: clean(memo.place), note: clean(memo.note),
});
// who a memo's cat may be: the registered ones, and those this memo already names (a removed cat's stays)
export const namesFor = (cats, memo) => [...new Set([...cats.map(c => c.name), ...memo?.cats.map(c => c.name) ?? [], '모름'])];

// a name is one word on one line: nothing invisible at all, not even what emoji are joined with
const word = s => clean(s).replace(/[\u200D\t\r\n]/g, '').normalize().trim();
const nicknamesOf = s => s.split(/[,，]/).map(word).filter(Boolean);

// ---- the cat form. A draft: what the inputs hold. photo: undefined keeps the stored one, null removes it, else a new one
export const blankDraft = () => ({ name: '', nicknames: '', looks: '', hasPhoto: false, photo: undefined });
export const draftOf = c => ({ id: c.id, name: c.name, nicknames: c.nicknames.join(', '), looks: c.looks, hasPhoto: c.hasPhoto, photo: undefined });
export const isBlank = d => d.id === undefined && !d.name.trim() && !d.nicknames.trim() && !d.looks.trim() && !d.photo;
// as it would be stored, so that a space more is no change
const AS_STORED = { name: word, nicknames: s => nicknamesOf(s).join(', '), looks: s => clean(s).trim() };
const differs = (draft, cat) => draft.photo !== undefined || Object.entries(AS_STORED).some(([f, as]) => as(draft[f]) !== as(draftOf(cat)[f]));
// base: the stored cats the form was built from
export const catsChanged = (drafts, base) => drafts.some(d => {
  if (d.id === undefined) return !isBlank(d);
  const cat = base.find(c => c.id === d.id);
  return !cat || differs(d, cat);
});

// The form brought up to the cats now stored (another device may have added, changed or removed one), keeping what was
// typed here. The draft objects stay the same ones: the inputs write into them
export function mergeCats(drafts, base, stored) {
  const was = new Map(base.map(c => [c.id, c])), now = new Map(stored.map(c => [c.id, c]));
  const taken = new Set(drafts.map(d => d.id)), merged = [];
  for (const draft of drafts) {
    if (draft.id === undefined) {
      // a stored cat of this name that the form never had: our own, saved with its answer lost, or the same one added elsewhere
      const name = word(draft.name), same = name && stored.find(c => c.name === name && !taken.has(c.id) && !was.has(c.id));
      if (same) {
        Object.assign(draft, { id: same.id, hasPhoto: same.hasPhoto });
        taken.add(same.id);
      } else if (isBlank(draft) && !base.length && stored.length) continue; // the empty form of a first visit
      merged.push(draft);
      continue;
    }
    const cat = now.get(draft.id), before = was.get(draft.id);
    if (!cat) {
      if (before && !differs(draft, before)) continue; // removed elsewhere
      delete draft.id; // being changed: saving makes it anew
      Object.assign(draft, { hasPhoto: false, photo: draft.photo ?? undefined });
    } else {
      if (before) for (const [f, as] of Object.entries(AS_STORED)) if (as(draft[f]) === as(draftOf(before)[f])) draft[f] = draftOf(cat)[f];
      draft.hasPhoto = cat.hasPhoto;
    }
    merged.push(draft);
  }
  merged.push(...stored.filter(c => !taken.has(c.id) && !was.has(c.id)).map(draftOf));
  return merged.length ? merged : [blankDraft()];
}

// The cat form as the server takes it ({ cats }), or { error } to show
export function catsToSave(drafts) {
  const taken = new Set(), cats = [];
  for (const d of drafts) {
    const name = word(d.name), nicknames = nicknamesOf(d.nicknames);
    if (!name) return { error: '고양이 이름을 적어 주세요' };
    if (nicknames.length > 5) return { error: '별명은 5개까지예요' };
    const own = [...new Set([name, ...nicknames].map(n => n.toLowerCase()))];
    if ([name, ...nicknames].some(n => n.length > 20)) return { error: '이름과 별명은 20자까지예요' };
    if (own.includes('모름')) return { error: "'모름'은 이름이나 별명으로 쓸 수 없어요" };
    if (own.some(n => taken.has(n))) return { error: '고양이마다 이름과 별명이 달라야 해요' };
    own.forEach(n => taken.add(n));
    cats.push({ ...d.id !== undefined && { id: d.id }, name, nicknames, looks: clean(d.looks).trim(), ...d.photo !== undefined && { photo: d.photo } });
  }
  return { cats };
}

// resting: nothing has moved for a while though nothing is wrong
export function analysisText({ waiting, aiDown, stuck }, total, { resting = false, noCats = false, failed = 0 } = {}) {
  if (stuck) return '저장 공간에 문제가 있어서 분석이 멈췄어요. PC를 확인해 주세요';
  if (!waiting) return !total ? '' : failed ? `${total}장 중 ${total - failed}장을 분석했어요. ${failed}장은 분석하지 못했어요` : `${total}장 모두 분석했어요`;
  const count = `${Math.max(0, total - waiting)}/${total}`;
  if (noCats) return `고양이를 등록하면 분석해요 (${waiting}장이 기다려요)`;
  if (aiDown) return `AI가 꺼져 있어요. 켜지면 이어서 분석해요 (${count})`;
  return resting ? `${count} 분석했어요. 잠시 쉬고 있어요. 통화 중에는 분석을 쉬어요` : `${count} 분석 중이에요`;
}

// failed: what another try may get up. refused: what none will (hopeless), listed with its reason and no more
export function uploadSummary({ done, skipped, failed, refused = [] }) {
  const counts = [`새로 올린 사진 ${done}장`, skipped && `이미 있던 사진 ${skipped}장`, failed.length && `못 올린 사진 ${failed.length}장`,
    refused.length && `올릴 수 없는 파일 ${refused.length}개`].filter(Boolean).join(', ');
  const then = failed.length ? ' 이 화면을 닫지 말고 [못 올린 사진만 다시 올리기]를 눌러 주세요.'
    : done ? ' 분석은 PC가 해요. 이 화면을 닫아도 돼요.' : refused.length ? ' 이 화면을 닫아도 돼요.' : '';
  return `올리기를 마쳤어요. ${counts}.${then}`;
}

// The whole list is megabytes: only when it changed, and not often while the analysis keeps changing it
// empty: nothing is on the page to move or to lose, so it is filled at once
export const listDue = ({ rev, have, waiting, since, empty = false }) => rev !== have && (empty || !waiting || since >= 30_000);

// Photos newer than what is on the page wait to be asked for: they come first, and would move what is under the finger.
// top: the newest number on the page, null before there is one
export function holdNew(photos, top) {
  const newest = photos.reduce((n, p) => Math.max(n, p.id), 0);
  const shown = top === null ? photos : photos.filter(p => p.id <= top);
  return shown.length && top !== null ? { shown, fresh: photos.length - shown.length, top } : { shown: photos, fresh: 0, top: newest };
}

// page counts from 0
export function pageOf(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  page = Math.min(Math.max(0, page), pages - 1);
  return { items: items.slice(page * size, (page + 1) * size), page, pages };
}

// a JPEG in base64, longest side at most `side`, turned the way it was taken
export async function shrink(blob, side) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff'; // see-through parts of a PNG would turn black
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}
