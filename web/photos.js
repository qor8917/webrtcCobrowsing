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
  login: '로그인이 풀렸어요. 새로고침해서 다시 로그인해 주세요',
  owner: '사진 주인만 쓸 수 있어요',
  bad: '저장하지 못했어요. 적은 내용을 확인해 주세요',
  edited: '직접 고친 메모는 AI가 다시 쓰지 않아요',
  gone: '이미 지운 사진이에요',
  empty: '빈 파일이에요',
};
export const why = e => WHY[e.error] ?? (e instanceof TypeError || e.name === 'TimeoutError' ? WHY.network : '잠시 뒤에 다시 해 주세요');

// these would meet every other photo too
const FOR_ALL = ['disk-full', 'no-cats', 'unavailable', 'login', 'owner'];
const BY_STATUS = { 401: 'login', 403: 'owner', 404: 'gone', 413: 'too-big', 415: 'not-image', 503: 'unavailable', 507: 'disk-full' };

// An answer's body, or an error that carries the server's word for it. busy: the same may be asked again in a while
export async function answerOf(r) {
  const body = await r.json().catch(() => ({}));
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

// send(file, sha) -> { id, isNew }
export function createSender({ fetch = (...a) => globalThis.fetch(...a), wait = sleep } = {}) {
  return async (file, sha) => {
    if (file.size > MAX_UPLOAD) throw Object.assign(new Error('too-big'), { error: 'too-big' }); // the server would hang up, which says nothing
    // cut off by the server after 5 minutes: do not wait for an answer that was lost on the way
    const post = async body => answerOf(await fetch(`/photos/api/upload?sha=${sha}`, { method: 'POST', body, signal: AbortSignal.timeout(6 * 60_000) }));
    return patiently(async () => {
      // without the bytes first: a photo the server has, or a busy server, costs no mobile data
      try { return await post(); } catch (e) {
        if (e.error !== 'empty' && e.error !== 'not-image') throw e;
      }
      return post(file);
    }, { wait });
  };
}

export async function hashFile(file) {
  const sum = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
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

// The cat form as the server takes it ({ cats }), or { error } to show. photo: undefined keeps the stored one, null removes it
export function catsToSave(drafts) {
  const taken = new Set(), cats = [];
  for (const d of drafts) {
    const word = s => clean(s).normalize().trim(), name = word(d.name), nicknames = d.nicknames.split(/[,，]/).map(word).filter(Boolean);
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
