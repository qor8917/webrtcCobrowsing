// What the phone page needs besides its own buttons.

// In-app browsers (Naver, KakaoTalk, ...) get no notifications: the same page in Chrome, or null when this one will do.
export function chromeLink(ua, href) {
  if (!/Android/.test(ua) || !/NAVER\(|KAKAOTALK|; wv\)|Instagram|FBAN|FBAV|Line\//.test(ua)) return null;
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
  taken: '이미 있는 이름이에요', bad: '다시 확인해 주세요',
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
