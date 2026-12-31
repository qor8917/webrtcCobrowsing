// Turns what a question says about the day ("작년 크리스마스") into yes or no for a photo's date. Dates are worked
// out here because a small model often gets them wrong, and on the Korean calendar: the container's clock is UTC.
const SEOUL = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
export const todayInSeoul = now => SEOUL.format(now);

const YEARS_AGO = { this: 0, last: 1, 'before-last': 2 };
const MONTHS_OF = { spring: [3, 4, 5], summer: [6, 7, 8], autumn: [9, 10, 11], winter: [12, 1, 2] };
const EVENTS = { christmas: { month: 12, days: [24, 25] }, 'new-year': { month: 1, days: [1] } };

// whole days since 1970, so that a week or a yesterday can cross a month or a year
const dayNumber = (year, month, day) => Date.UTC(year, month - 1, day) / 86_400_000;
const parts = date => date.split('-').map(Number);

function inRel(rel, date, today) {
  const [y, m] = parts(date), [ty, tm] = parts(today);
  const day = dayNumber(...parts(date)), now = dayNumber(...parts(today));
  const monday = now - (new Date(today).getUTCDay() + 6) % 7;
  switch (rel) {
    case 'today': return day === now;
    case 'yesterday': return day === now - 1;
    case 'this-week': return day >= monday && day < monday + 7;
    case 'last-week': return day >= monday - 7 && day < monday;
    case 'this-month': return y === ty && m === tm;
    case 'last-month': return y * 12 + m === ty * 12 + tm - 1;
    default: return false;
  }
}

// A winter is named after the year of its December: "작년 겨울" runs from last December to this February. "올해 겨울"
// is the latest winter that has begun, as the one named after this year has no photos before December.
function yearFits(said, date, season, today) {
  const [y, m] = parts(date), [ty, tm] = parts(today);
  const winter = season === 'winter';
  let asked = typeof said === 'number' ? said : ty - YEARS_AGO[said];
  if (winter && said === 'this' && tm < 12) asked -= 1;
  return (winter && m <= 2 ? y - 1 : y) === asked;
}

// Everything said has to hold together. What cannot (30 February) fits no day.
export function matchesWhen(takenOn, when, today) {
  if (!when || Object.values(when).every(v => v === null)) return true;
  if (!takenOn) return false;
  const [, month, day] = parts(takenOn);
  const { year, season, event, rel } = when;
  if (year !== null && !yearFits(year, takenOn, season, today)) return false;
  if (when.month !== null && month !== when.month) return false;
  if (when.day !== null && day !== when.day) return false;
  if (season !== null && !MONTHS_OF[season]?.includes(month)) return false;
  if (event !== null && !(EVENTS[event]?.month === month && EVENTS[event].days.includes(day))) return false;
  return rel === null || inRel(rel, takenOn, today);
}

const LABELS = {
  year: { this: '올해', last: '작년', 'before-last': '재작년' },
  season: { spring: '봄', summer: '여름', autumn: '가을', winter: '겨울' },
  event: { christmas: '크리스마스', 'new-year': '새해' },
  rel: { today: '오늘', yesterday: '어제', 'this-week': '이번 주', 'last-week': '지난주', 'this-month': '이번 달', 'last-month': '지난달' },
};

// The words for a chip, as they were said: no date is worked out, so today is not needed.
export function labelOf(when, today) {
  if (!when) return '';
  const { year, month, day, season, event, rel } = when;
  return [
    typeof year === 'number' ? `${year}년` : LABELS.year[year],
    LABELS.season[season],
    month && `${month}월`,
    day && `${day}일`,
    LABELS.event[event],
    LABELS.rel[rel],
  ].filter(Boolean).join(' ');
}
