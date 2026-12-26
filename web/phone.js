// What the phone page needs besides its own buttons.

// Our own app (app/) shows these pages and says so in the browser's name.
export const inApp = ua => /\bCobrowseApp\/\d/.test(ua);

// In-app browsers (Naver, KakaoTalk, ...) get no notifications: the same page in Chrome, or null when this one will do.
export function chromeLink(ua, href) {
  if (inApp(ua) || !/Android/.test(ua) || !/NAVER\(|KAKAOTALK|; wv\)|Instagram|FBAN|FBAV|Line\//.test(ua)) return null;
  return `intent://${href.replace(/^https:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
}

export function when(at, now = new Date()) {
  const d = new Date(at), time = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}`;
}

const RESULT = { missed: ['응답 없음', '부재중'], declined: ['거절됨', '거절'], accepted: ['건 전화', '받은 전화'] };
export const resultText = c => RESULT[c.result]?.[c.mine ? 0 : 1] ?? '';

export const WHY = {
  busy: '지금 통화 중이에요', off: '상대가 아직 전화 받기를 켜지 않았어요', slow: '방금 여러 번 걸었어요. 1분 뒤에 다시 걸어 주세요',
  nobody: '이제 전화할 수 없는 사람이에요', over: '이미 끝난 전화예요', invite: '이미 썼거나 기한이 지난 링크예요. 상담사에게 새 링크를 받아 주세요',
  login: '이 폰의 등록이 풀렸어요. 상담사에게 새 등록 링크를 받아 주세요', taken: '이미 있는 이름이에요', bad: '다시 확인해 주세요',
};

// Rings on this page. false when the browser allows no sound before a first tap: then a notification has to do it.
export function createRinger(Audio = globalThis.AudioContext) {
  let audio, timer;
  const beep = () => {
    for (const [i, f] of [880, 1100, 880, 1100].entries()) {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .25;
      o.frequency.value = f;
      g.gain.setValueAtTime(.35, t);
      g.gain.exponentialRampToValueAtTime(.001, t + .24);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + .25);
    }
    navigator.vibrate?.([700]);
  };
  return {
    unlock() { audio ??= new Audio(); audio.resume(); },
    start() { audio ??= new Audio(); if (audio.state !== 'running') return false; if (!timer) { beep(); timer = setInterval(beep, 2000); } return true; },
    stop() { clearInterval(timer); timer = null; navigator.vibrate?.(0); },
  };
}

// A phone's contact list: under ㄱ, ㄴ, ㄷ ... (tense consonants with their plain one), then A-Z, then the rest.
const FIRST = 'ㄱㄱㄴㄷㄷㄹㅁㅂㅂㅅㅅㅇㅈㅈㅊㅋㅌㅍㅎ';
const letter = name => {
  const c = name.charCodeAt(0);
  return c >= 0xac00 && c <= 0xd7a3 ? FIRST[Math.floor((c - 0xac00) / 588)] : /^[a-z]/i.test(name) ? name[0].toUpperCase() : '#';
};
export function groups(people) {
  const rank = k => (k === '#' ? 2 : /[A-Z]/.test(k) ? 1 : 0), by = new Map();
  for (const p of [...people].sort((a, b) => a.name.localeCompare(b.name, 'ko'))) by.set(letter(p.name), [...by.get(letter(p.name)) ?? [], p]);
  return [...by].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, 'ko'));
}

// A round button of the ringing screen: tap it, or push it away in any direction, as on a phone's own.
export function slidable(button, act, far = 80) {
  let from = null, moved = 0;
  const dist = e => Math.hypot(e.clientX - from[0], e.clientY - from[1]);
  const back = () => { from = null; button.style.translate = ''; button.classList.remove('moving', 'far'); };
  button.addEventListener('pointerdown', e => { from = [e.clientX, e.clientY]; moved = 0; try { button.setPointerCapture(e.pointerId); } catch { /* already up */ } });
  button.addEventListener('pointermove', e => {
    if (!from) return;
    moved = Math.max(moved, dist(e));
    if (moved < 16) return; // a finger is never quite still
    button.style.translate = `${e.clientX - from[0]}px ${e.clientY - from[1]}px`;
    button.classList.toggle('moving', true);
    button.classList.toggle('far', dist(e) >= far);
  });
  button.addEventListener('pointerup', e => { if (!from) return; const go = dist(e) >= far; back(); if (go) act(); });
  button.addEventListener('pointercancel', () => back());
  button.addEventListener('click', e => { if (e.detail === 0 || moved < 16) act(); });
}

// calls come latest first; on the page they read downwards, the latest next to the call button
export const history = (calls, latest = calls.length) => calls.slice(0, latest).reverse();
