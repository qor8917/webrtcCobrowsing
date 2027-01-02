// What the phone page needs besides its own buttons.

// Our own app (app/) shows these pages and says so in the browser's name.
export const appVersion = ua => Number(/\bCobrowseApp\/(\d+)/.exec(ua)?.[1] ?? 0); // 2: opens the phone's settings when told to, 3: says what the phone allows, 5: rings for the page, 6: makes the sounds of dialling and hanging up and says by which volume a call is heard
export const inApp = ua => /\bCobrowseApp\/\d/.test(ua);

// In-app browsers (Naver, KakaoTalk, ...) get no notifications: the same page in Chrome, or null when this one will do.
export function chromeLink(ua, href) {
  const iPhone = /iPhone|iPad|iPod/.test(ua);
  if (inApp(ua) || !(iPhone || /Android/.test(ua)) || !/NAVER\(|KAKAOTALK|; wv\)|Instagram|FBAN|FBAV|Line\//.test(ua)) return null;
  if (iPhone) return href.replace(/^https:/, 'googlechromes:'); // Chrome's own scheme there: nothing opens without Chrome
  return `intent://${href.replace(/^https:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
}

export const timeOf = at => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

function dayOf(at, now) {
  const d = new Date(at), ago = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).toDateString() === d.toDateString();
  if (ago(0)) return '오늘';
  if (ago(1)) return '어제';
  return d.toLocaleDateString('ko-KR', { ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }), month: 'long', day: 'numeric', weekday: 'long' });
}
// calls in the order given, under a row for each day
export function days(calls, now = new Date()) {
  const list = [];
  for (const c of calls) {
    const day = dayOf(c.at, now);
    if (list.at(-1)?.[0] === day) list.at(-1)[1].push(c); else list.push([day, [c]]);
  }
  return list;
}

// As a phone's own list has it: a call made is one icon whatever became of it.
const MADE = { missed: '발신, 응답 없음', declined: '발신, 상대가 거절' };
const GOT = { missed: ['missed', '부재중'], declined: ['declined', '거부'] };
export function callKind({ result, mine }) {
  const [icon, label] = mine ? ['out', MADE[result] ?? '발신'] : GOT[result] ?? ['in', '수신'];
  return { icon, label };
}

// under a name in the list: an iPhone or a Mac, and whether that device rings by itself
const KINDS = { iPhone: '아이폰', Mac: '맥' };
export const about = p => [(p.on ?? []).map(k => KINDS[k]).filter(Boolean).join('과 '), p.ready ? '' : '상담 전화를 열어 두면 울려요'].filter(Boolean).join(', ');

export const WHY = {
  busy: '지금 통화 중이에요', slow: '방금 여러 번 걸었어요. 1분 뒤에 다시 걸어 주세요',
  nobody: '이제 전화할 수 없는 사람이에요', over: '이미 끝난 전화예요', invite: '이미 썼거나 기한이 지난 링크예요. 상담사에게 새 링크를 받아 주세요',
  login: '이 폰의 등록이 풀렸어요. 상담사에게 새 등록 링크를 받아 주세요', taken: '이미 있는 이름이에요', bad: '다시 확인해 주세요',
};

// Rings on this page. false when the browser allows no sound before a first tap: then a notification has to do it.
// bell(on): our app rings instead, with the phone's own ringtone and at its volume; told again and again while it lasts
export function createRinger(Audio = globalThis.AudioContext, bell = null) {
  if (bell) {
    let on = false;
    const shake = () => globalThis.navigator?.vibrate?.([700]);
    let timer;
    return {
      unlock() {},
      start() { if (!on) { on = true; shake(); timer = setInterval(shake, 2000); } bell(true); return true; },
      stop() { if (!on) return; on = false; clearInterval(timer); globalThis.navigator?.vibrate?.(0); bell(false); },
    };
  }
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

// Who rings. alone: this page is only the ringing over the lock screen (app/, IncomingActivity.kt), where the app rings by itself:
// nothing here may open a sound output, not even the tap that answers. It would be one by the media volume, and the call, which
// follows within a second, would be heard by it (sound-gate.js).
// Another notification each time, and the one before it is closed: one under the same tag only changes what a Mac already has in its
// list, and is seen once. sw.js does the same, but cannot import this.
export async function notify(reg, m) {
  const before = await ringings(reg, m.call);
  await reg.showNotification(`📞 ${m.name} 전화`, { tag: `call-${Date.now()}`, icon: '/icon-192.png?v=2', body: '받으려면 누르세요', data: m });
  for (const n of before) n.close();
}
export const ringings = async (reg, call) => (await reg?.getNotifications() ?? []).filter(n => n.data?.call && (!call || n.data.call === call));

// A browser rings by ordinary notifications only, again with every push (sw.js). One without any (an iPhone's, unless the page is
// on its home screen) would be silent: there the page rings. Never on Android, for the reason above.
export const notified = (ua, push = 'PushManager' in globalThis) => !appVersion(ua) && (push || /Android/.test(ua));
export function ringerFor({ ua, alone = false, push, post, Audio = globalThis.AudioContext }) {
  if (alone || notified(ua, push)) return { unlock() {}, start: () => false, stop() {} };
  return createRinger(Audio, appVersion(ua) >= 5 ? on => post({ type: 'bell', on }) : null);
}

// What the caller hears until the other side answers, and what both hear when a call is over. Our app makes them, by the call's
// volume. Nothing else on Android may: a sound of the page just before a call leaves a media output behind, which the other
// side's voice would then go by (sound-gate.js).
// The tunes, struck softly as on a marimba: [Hz, when (ms)]. The app gets them from here (since 0.8.14), so another tune needs no new app.
const TUNES = {
  dial: { notes: [[523.25, 0], [783.99, 210], [659.26, 420], [1046.5, 630]], every: 3000 },
  end: { notes: [[783.99, 0], [659.26, 150], [523.25, 300]] },
};
export function createTones({ ua = globalThis.navigator?.userAgent ?? '', post = m => globalThis.CobrowseApp.postMessage(JSON.stringify(m)), Audio = globalThis.AudioContext } = {}) {
  if (appVersion(ua) >= 6) { const tell = kind => () => post({ type: 'tone', kind, ...TUNES[kind] }); return { native: true, dial: tell('dial'), off: tell('off'), end: tell('end') }; }
  if (/Android/.test(ua) || !Audio) return { native: false, dial() {}, off() {}, end() {} };
  let audio, timer;
  // as Tones.kt does: the note, and two octaves above it a short knock
  const strike = (hz, at, loud, long) => {
    const g = audio.createGain(), o = audio.createOscillator(), t = audio.currentTime + at / 1000;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + .006); g.gain.exponentialRampToValueAtTime(.0005, t + long);
    o.frequency.value = hz;
    o.connect(g); g.connect(audio.destination);
    o.start(t); o.stop(t + long);
  };
  const play = ({ notes }) => { for (const [hz, at] of notes) { strike(hz, at, .16, 1.2); strike(hz * 4, at, .025, .15); } };
  const off = () => { clearInterval(timer); timer = null; audio?.close(); audio = null; };
  return {
    native: false, off,
    dial() {
      if (timer) return;
      off();
      audio = new Audio();
      play(TUNES.dial);
      timer = setInterval(play, TUNES.dial.every, TUNES.dial);
    },
    end() { off(); audio = new Audio(); play(TUNES.end); },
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
    const z = Number(button.ownerDocument?.documentElement.style.getPropertyValue('--z')) || 1; // the page may be enlarged (zoom.js)
    button.style.translate = `${(e.clientX - from[0]) / z}px ${(e.clientY - from[1]) / z}px`;
    button.classList.toggle('moving', true);
    button.classList.toggle('far', dist(e) >= far);
  });
  button.addEventListener('pointerup', e => { if (!from) return; const go = dist(e) >= far; back(); if (go) act(); });
  button.addEventListener('pointercancel', () => back());
  button.addEventListener('click', e => { if (e.detail === 0 || moved < 16) act(); });
}

// calls come latest first; on the page they read downwards, the latest next to the call button
export const history = (calls, latest = calls.length) => calls.slice(0, latest).reverse();

// for the dot on the settings button
export const anyOff = rows => rows.some(r => r.state === 'off');

// The settings page: what this phone allows us, and what is lost without it. seen: camera, microphone, overlay, location as the
// app (true, false) or the browser ('granted', 'prompt', 'denied') tells; what neither tells is left out.
const STATE = { on: '켜짐', off: '꺼짐', ask: '쓸 때 물어봄' };
// iPhone: our app there. It never draws over others, and without Apple's way to wake it there is no switch that would help
export function settingRows({ app, alarm, full, seen, iPhone = false }) {
  if (iPhone) { seen = { ...seen, overlay: undefined }; if (!alarm) alarm = full = undefined; }
  const of = v => ({ true: 'on', granted: 'on', false: 'off', denied: 'off', prompt: 'ask' })[v];
  return [
    ['alarm', '전화 알림', alarm, '꺼져 있으면 전화가 와도 이 기기가 울리지 않아요'],
    ['full', '잠금 화면에 전화 표시', app ? full : undefined, '화면이 꺼져 있어도 받기와 거절 버튼이 크게 나와요'],
    ['camera', '카메라', seen.camera, '꺼져 있으면 상대가 내 얼굴을 못 봐요'],
    ['microphone', '마이크', seen.microphone, '꺼져 있으면 상대가 내 목소리를 못 들어요'],
    ['overlay', '화면 공유 중 상대 표시 보기', app ? seen.overlay : undefined, '꺼져 있으면 상대가 그린 표시가 나에게도, 상대에게도 안 보여요'],
    ['location', '위치', seen.location, '코브라우징 중인 사이트가 내 위치를 물을 때만 써요'],
  ].map(([id, name, value, note]) => ({ id, name, note, state: of(value), label: STATE[of(value)] })).filter(r => r.state);
}
