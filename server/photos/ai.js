import { ACTIONS, POSTURES } from './vocab.js';

// Hands photos and questions to the model (Ollama, on this PC or another one of ours). A JSON schema goes with each request, but the answer
// is checked here all the same. Errors end up in logs: they never carry the question, the memo or the answer.
const DESCRIBE_MS = 120_000, WARM_MS = 120_000;
// the same in every request: Ollama loads the model again when the context size changes
const NUM_CTX = 8192, KEEP_ALIVE = '30m';
const CATS = 10, TEXT = 200, WORDS = 5, WORD = 20;
const SPAN = { // what a question can say about the day, besides the year
  month: Array.from({ length: 12 }, (_, i) => i + 1),
  day: Array.from({ length: 31 }, (_, i) => i + 1),
  season: ['spring', 'summer', 'autumn', 'winter'],
  event: ['christmas', 'new-year'],
  rel: ['today', 'yesterday', 'this-week', 'last-week', 'this-month', 'last-month'],
};
const YEARS = ['this', 'last', 'before-last'];
// what a question can ask for: 'other' and 'unknown' are things to write in a memo, not to search by
const ASKED_ACTIONS = ACTIONS.filter(v => v !== '기타' && v !== '모름');
const ASKED_POSTURES = POSTURES.filter(v => v !== '기타' && v !== '모름');

const str = { type: 'string' };
const oneOf = list => ({ type: 'string', enum: list });
const list = items => ({ type: 'array', items });
const obj = properties => ({ type: 'object', properties, required: Object.keys(properties) });
const orNull = (...kinds) => ({ anyOf: [...kinds, { type: 'null' }] });

// count comes before cats, coat before name, and body before action and posture: the model looks, then decides.
// toMemo leaves all three out.
const memoFormat = names => obj({
  count: { type: 'integer' }, cats: list(obj({ coat: str, name: oneOf([...names, '모름']), body: str, action: oneOf(ACTIONS), posture: oneOf(POSTURES), face: str, note: str })),
  place: str, note: str,
});
const QUERY_FORMAT = obj({
  cats: list(str), actions: list(oneOf(ASKED_ACTIONS)), postures: list(oneOf(ASKED_POSTURES)), words: list(str),
  when: orNull(obj({
    year: orNull(oneOf(YEARS), { type: 'integer' }),
    ...Object.fromEntries(Object.entries(SPAN).map(([k, v]) => [k, orNull({ type: typeof v[0] === 'number' ? 'integer' : 'string', enum: v })])),
  })),
});

const describePrompt = cats => `너는 고양이 사진을 기록한다. 보이는 것만 한국어로 적어라.
우리 고양이:
${cats.map(c => `- ${c.name}: ${c.looks}`).join('\n')}
고를 수 있는 행동: ${ACTIONS.join(', ')}
고를 수 있는 자세: ${POSTURES.join(', ')}
먼저 count에 이 사진에 실제로 있는 고양이 수를 세어 적고, cats에는 그 수만큼만 적어라. 없는 고양이를 만들지 마라.
자세와 행동을 고르기 전에, body에 위로 보이는 것이 등인지 배인지 옆구리인지, 다리가 어디 있는지, 무엇 위에 있는지나 누가 안고 있는지를 짧게 적어라.
자세 구분:
- 엎드림은 배가 바닥에 닿고 등이 위다. 앞발은 앞으로 나오거나 몸 옆에 놓인다.
- 옆으로 누움은 몸 한쪽이 바닥에 닿고 옆구리가 위이며, 네 다리가 옆으로 뻗는다.
- 배 보이고 누움은 등이 바닥이고 배가 위나 카메라를 향한다. 다리가 들려 있거나 벌어져 있고, 얼굴이 뒤집혀 보이기도 한다.
- 식빵은 앞발을 몸 밑에 접어 넣고 웅크림, 앉음은 앞다리를 세움, 몸을 말고 있음은 동그랗게 만 것이다.
안겨 있기는 사람의 팔, 손, 무릎이 고양이를 받치거나 안은 것이 보일 때만이다. 이불, 방석, 소파에 누운 것은 안겨 있기가 아니다.
보이는 고양이는 일부가 가려졌어도 모두, 고양이마다 따로 적어라. 먼저 coat에 보이는 털색, 무늬, 흰 부분을 적고, name은 그 털에 생김새가 가장 가까운 우리 고양이를 골라라.
어둡거나 노란 조명이거나, 뒷모습이거나, 몸 일부만 보여도 가장 가까운 고양이를 골라라. 털색을 전혀 알아볼 수 없거나 우리 고양이 누구와도 분명히 다를 때만 name을 "모름"으로 적어라.
우리 고양이가 둘이고 사진에 두 마리가 있으면 보통 한 마리씩이다.
표정은 눈, 입, 귀의 모양만 적고 기분은 추측하지 마라. note는 한 문장이다.`;

// made-up cats, so that no example is about one of ours
const example = (cats, actions = [], postures = [], words = [], when = null) => ({ cats, actions, postures, words, when });
const day = when => ({ year: null, month: null, day: null, season: null, event: null, rel: null, ...when });
const EXAMPLES = [
  ['보리 하품', example(['보리'], ['하품'])],
  ['식빵 굽는 콩이', example(['콩이'], [], ['식빵'])],
  ['보리 쭈욱 기지개', example(['보리'], [], ['기지개'])],
  ['둘이 자는 거 있어?', example(['보리', '콩이'], ['잠'])],
  ['작년 여름에 콩이 창밖 보던 거', example(['콩이'], ['창밖 보기'], [], [], day({ year: 'last', season: 'summer' }))],
  ['바구니에 들어간 보리', example(['보리'], [], [], ['바구니'])],
  ['어제 사진', example([], [], [], [], day({ rel: 'yesterday' }))],
  ['2021년 겨울에 자던 거 찾아줘', example([], ['잠'], [], [], day({ year: 2021, season: 'winter' }))],
];

const understandPrompt = cats => `가족이 고양이 사진을 찾는 말을 조건으로 바꿔라. 오타는 고쳐서 이해해라. 말하지 않은 조건은 비워라. 말에 때가 없으면 when은 null이다.
우리 고양이: ${cats.map(c => c.nicknames.length ? `${c.name}(별명: ${c.nicknames.join(', ')})` : c.name).join(', ')}
고를 수 있는 행동: ${ASKED_ACTIONS.join(', ')}
고를 수 있는 자세: ${ASKED_POSTURES.join(', ')}
행동이나 자세를 말하지 않았으면 빈 목록이다. 목록으로 나타낼 수 없는 물건이나 장소만 words에 짧은 낱말로 적어라. 날짜는 계산하지 말고 말한 그대로 when에 나눠 적어라.
when의 year는 올해 this, 작년 last, 재작년 before-last, 연도를 말했으면 그 숫자다. season은 봄 spring, 여름 summer, 가을 autumn, 겨울 winter. event는 크리스마스 christmas, 새해 new-year. rel은 오늘 today, 어제 yesterday, 이번 주 this-week, 지난주 last-week, 이번 달 this-month, 지난달 last-month.
예시 (고양이가 보리, 콩이일 때):
${EXAMPLES.map(([q, a]) => `"${q}" → ${JSON.stringify(a)}`).join('\n')}`;

// The model takes about 1,000 tokens for a picture however small: more than four references would not fit NUM_CTX
const REFERENCES = 4;

// The photo to record, after the cats' reference photos (cat.photo, a small JPEG) when there are any. The references
// are an earlier turn: in one message with the photo, the real model wrote down only the first of two cats.
function describeTurns(jpeg, cats) {
  const shown = cats.filter(c => c.photo).slice(0, REFERENCES);
  const turn = (content, pictures) => ({ role: 'user', content, images: pictures.map(b => b.toString('base64')) });
  if (!shown.length) return [turn('이 사진을 기록해라.', [jpeg])];
  const whose = shown.map((c, i) => `사진 ${i + 1}은 ${c.name}의 대표 사진이다.`).join(' ');
  return [
    turn(`우리 고양이의 대표 사진이다. ${whose} 이름을 고를 때 견주어 보아라.`, shown.map(c => c.photo)),
    { role: 'assistant', content: '알겠다.' },
    turn('마지막 사진만 기록해라. 보이는 고양이는 대표 사진과 같은 고양이여도 고양이마다 따로 모두 적어라.\n이 사진에 없는 고양이는 대표 사진에 있어도 적지 마라. 대표 사진은 이름을 고를 때만 보고, 자세와 행동은 이 사진만 보고 골라라. place와 note에는 이 사진의 것만 적고 대표 사진은 말하지 마라.', [jpeg]),
  ];
}

export const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
// Free text, as a memo may hold it: one kind of line break, and no control or invisible characters but the joiner
// emoji are made with. What a person writes is checked against the same (http.js), so a memo can be saved back.
export const UNWANTED = /(?![\n\t\u200D])[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu;
export const lines = v => v.replace(/\r\n?/g, '\n');
// the cut may fall inside an emoji: its half goes too
const text = (v, max = TEXT) => typeof v === 'string' ? lines(v).replace(UNWANTED, '').trim().slice(0, max).replace(/\p{Cs}/gu, '').trimEnd() : '';

// a name with a stray space is still that cat
const named = (cats, said) => cats.find(c => [c.name, ...c.nicknames ?? []].some(n => n.trim() === said));

// The model loses names, so they are also looked for in the question. A name counts when it starts a word and what
// follows is a particle or what a cat does, run into it: "까망이랑" and "나비자는" are that cat, "나비넥타이" is not.
// Longest first, each found name taken out.
const TAIL = '(?:이|가|는|은|도|를|을|랑|하고|와|과|의|야|아|만|한테|에게|네|들|까지|부터|처럼|보다|나|요|꺼|거)*'
  + '(?:(?:자는|자던|잠|하품|밥|먹|노는|놀던|그루밍|식빵|사진)\\p{L}*)?';
// "둘이", "같이" after "with someone or something" are about that and one cat, not two cats: "아빠랑 단 둘이"
const COMPANY = /\p{L}(?:랑|와|과|하고)(?!\p{L})/u;
// two of something else ("새 두 마리") are not the two cats
const BOTH = /(?<![\p{L}\p{N}])(?:둘이|둘\s*다|(?<!(?:(?<!\p{L})(?:새|개|쥐)|강아지|비둘기|참새|인형|물고기|벌레)\s*)두\s*(?:마리|냥이))/u;
// nor is a length of time ("3년 함께"), living or doing something together, or looking at the photos together. Seeing
// counts as the cats' only when what they look at is named: "같이 창밖 보는", "같이 보는 창밖". Otherwise whole forms:
// "같이 하품" and "같이 살금살금" are both cats
const SIGHTS = '창밖|창|밖|하늘|새(?![\\p{L}])|티비|[Tt][Vv]';
const TOGETHER = new RegExp('(?<![\\p{L}\\p{N}])(?<!(?:\\d\\s?(?:년|개월|달|일)|동안)\\s*)(?:같이|함께)(?!\\s*(?:'
  + `보(?!(?:는|던|고\\s*있는)\\s*(?:${SIGHTS}))|볼(?!\\s*(?:을|비비|부비|맞))|봐|봅|봤|본(?!\\p{L})`
  + '|(?:한|해|할)(?!\\p{L})|한\\s?지(?!\\p{L})|했|해\\s?[온준줘왔]|하(?:는|던|게|고|며|자|기|면)(?!\\p{L})'
  + '|지낸|지내|지냈|살(?:기|면|아|던|며|고|았|게|(?!\\p{L}))|산(?!\\p{L})|사는))', 'u');
const saysBoth = question => [BOTH, TOGETHER].some(pattern => {
  const m = pattern.exec(question);
  return m && !COMPANY.test(question.slice(0, m.index));
});

function readNames(question, cats) {
  const names = cats.flatMap(cat => [cat.name, ...cat.nicknames].map(n => ({ cat, n: n.trim() })))
    .filter(v => v.n).sort((a, b) => b.n.length - a.n.length);
  const found = new Set();
  let rest = question;
  for (const { cat, n } of names) {
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${TAIL}(?![\\p{L}\\p{N}])`, 'gu');
    rest = rest.replace(word, () => { found.add(cat); return ' '; });
  }
  // with one cat named, "together" may be with a thing or a person: adding the other cat would hide right photos
  if (!found.size && cats.length === 2 && saysBoth(question)) cats.forEach(c => found.add(c));
  return { found, rest };
}

// Time words written plainly are read by code, as the names are: the model leaves them out, turns a year into
// "this year", or calls a date an event and drops the date.
const word = (words, tail) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})${tail ? `(?=(?:${tail})*(?![\\p{L}\\p{N}]))` : ''}`, 'gu');
// what may follow a season and leave it that word: "겨울에" is winter, "겨울잠" is not
const AFTER = '날|철|에는|에도|에|엔|은|는|이었\\p{L}{0,3}|였\\p{L}{0,3}|인가|이|의|도|쯤|때|부터|까지|사진|휴가|방학';
const END = `(?:${AFTER})*(?![\\p{L}\\p{N}])`;
const season = name => word(`(?:(?:올\\s?해|지난\\s?해|지지난\\s?해|이번\\s?해|재작년|작년|지난|이번|올|초|늦|한)\\s?)?${name}`, AFTER);
// "봄" is also "saw" ("하품하는 거 봄"): spring only with a time before it, a particle on it, or "사진" after it
const SPRING = new RegExp('(?<![\\p{L}\\p{N}])(?:'
  + `(?:올\\s?해|지난\\s?해|지지난\\s?해|이번\\s?해|재작년|작년|지난|이번|올|초|늦|한)\\s?봄(?=${END})`
  + `|(?<=\\d\\s?년도?\\s)봄(?=${END})`
  + `|봄(?=(?:${AFTER})+(?![\\p{L}\\p{N}]))`
  + '|(?<!(?:거|것|걸|건|을|를|는|은|도|랑)\\s)봄(?=\\s*(?:사진|날)))', 'gu');
// Christmas is the day unless a thing of the season follows it, with only describing words between ("크리스마스 트리",
// "크리스마스 빨간 모자"), or the question is about the time around it. Any other word between them, or a particle on
// the word itself, makes it the day: "크리스마스 아침 선물", "크리스마스에 트리 앞".
const CHRISTMAS_THINGS = '트리|장식|모자|머리띠|꼬깔|고깔|화환|루돌프|옷|선물|리스|케이크|카드|양말|인형|노래|캐럴|분위기|느낌|담요|스웨터|리본|목도리|조끼|망토|오너먼트|전구|쿠키|소품|의상|컨셉|풍|배경|방석|쿠션|장난감|산타';
const DESCRIBING = '[^\\s]*(?:색|빨간|빨강|파란|파랑|노란|노랑|하얀|까만|검은|검정|초록|분홍|핑크|쁜|운|한)|흰|큰|작은|긴|짧은';
const AROUND = '(?:전|후|뒤)(?:에|날|부터|까지|쯤)?(?![\\p{L}])|다음|지나|지난|직전|직후|이전|이후';
const christmas = names => new RegExp(`(?<![\\p{L}\\p{N}])(?:${names})`
  + `(?!절?(?:용|의)?(?:\\s+(?:${DESCRIBING}))*\\s*(?:${CHRISTMAS_THINGS}))`
  + `(?!절?(?:\\s*(?:날|때|당일))?\\s*(?:${AROUND}))`, 'gu');

// "3일 전", "3일 동안" count time, they do not name it. A year of four digits is always a year, unless the question is
// about before or after it.
const COUNTED = '전|후|뒤|동안|지나|지났|간(?!식)|째|만\\s?에|마다|넘|이상|정도|내내|연속|된|차|살|생(?!일)';
const NOT_DAY = `\\s*(?:${COUNTED}|\\d+\\s?(?:식|번|회))`;
const NOT_YEAR = '\\s*(?:전|후|이전|이후)';
const PLAIN = {
  year: {
    this: word('올\\s?(?:해|봄|여름|가을|겨울|크리스마스)|금년|이번\\s?(?:해|년)'),
    last: word('(?<!재\\s)(?:작년|지난\\s?해)'),
    'before-last': word('재\\s?작년|지지난\\s?해'),
  },
  season: { spring: SPRING, summer: season('여름'), autumn: season('가을'), winter: season('겨울') },
  event: { christmas: christmas('크리스마스|크리스마쓰|성탄|[Xx]-?mas|[Cc]hristmas'), 'new-year': word('새해|신정', `${AFTER}|첫날`) },
  rel: {
    today: word('오늘'), yesterday: word('어제|어젯|어저께'), 'this-week': word('이번\\s?주|금주'), 'last-week': word('(?:지난|저번)\\s?주'),
    'this-month': word('이번\\s?달|이달'), 'last-month': word('(?:지난|저번)\\s?달(?!리)'),
  },
};
const KOREAN_MONTHS = ['일', '이', '삼', '사', '오', '유', '칠', '팔', '구', '시', '십일', '십이'];
const MONTH = '(1[0-2]|0?[1-9])', DAY = '(3[01]|[12]\\d|0?[1-9])';
const FULL_DATE = new RegExp(`(?<!\\d)(19\\d\\d|20\\d\\d)\\s?([-./])\\s?${MONTH}\\s?\\2\\s?${DAY}(?!\\d)`, 'g');
const SLASH_DATE = new RegExp(`(?<![\\d/.])${MONTH}/${DAY}(?![\\d/.])`, 'g');
const FRACTIONS = ['1/2', '1/3', '2/3', '1/4', '3/4']; // read as parts of something, never as days of January to March

// A day or a year of two digits is as often a length of time ("10일 지나서", "함께한 15년"), so it needs a sign of
// being a date next to it.
const SHORT_YEAR = new RegExp('(?<!\\d)(?<!(?:지|한|된|운|낸|산)\\s*)(\\d{2})\\s?년(?='
  + '도(?!\\s*(?:더|넘|안|채|훨|지|된))'
  + `|\\s?(?:${MONTH}\\s?월|(?:${KOREAN_MONTHS.join('|')})월|(?:봄|여름|가을|겨울)(?!을|를)|크리스마스|성탄|새해|(?:초|말)(?!\\p{L}))`
  + '|(?:에는|에도|에|엔)(?![\\p{L}\\p{N}])(?!\\s*(?:한|두|걸|\\d\\s?번)))', 'gu');
const DAY_WORD = new RegExp(`(?<!\\d)${DAY}\\s?일(?!${NOT_DAY})`
  + '(?=(?:날|만|에는|에도|에|엔|은|는|이랑|이나|이|의|도|자|쯤|경|부터|까지|사진|하고|랑|나|과|와)*(?![\\p{L}\\p{N}]))', 'gu');
const AFTER_MONTH = new RegExp(`(?:\\d\\s?월|(?<![\\p{L}\\p{N}])(?:${KOREAN_MONTHS.join('|')})월)(?:\\s?의)?\\s?$`, 'u');
// "25일에" points at a day; "10일에 한 번" and "생후 20일에" do not
const DAY_PARTICLE = /^\s?[일](?:날|에는|에도|에(?!\s*(?:한|두|걸|\d))|엔|자|쯤|경)/;
const AGE = /(?:생후|지|한|입양)\s*$/;
// the number a list or a range names before or after this one: "24~25일", "25일이랑 26"
const LINK = '(?:이랑|랑|하고|이나|나|과|와|또는|아니면|부터|에서|~|,|-)';
const before = unit => new RegExp(`(?<!\\d)(\\d{1,2})\\s?(?:${unit})?\\s?${LINK}\\s?$`);
const DAY_BEFORE = before('일'), MONTH_BEFORE = before('월');
const DAY_AFTER = /^(?:이랑|랑|하고|이나|또는|\s?[~,-])\s?(\d{1,2})(?![\d월년개마번살명장/])/;

// Any day or year named at all, to tell whether there is more than one ("24일 말고 25일"): amounts of time are not
const DAY_NAMED = new RegExp(`(?<!\\d)${DAY}\\s?일(?!${NOT_DAY})`, 'g');
const YEAR_NAMED = new RegExp(`(?<!\\d)(?<!(?:지|한|된|운|낸|산)\\s*)(\\d{4}|\\d{2})\\s?년(?!\\s*(?:${COUNTED}|지기|가까이|함께|같이|키운|짜리))`, 'g');
const fullYear = digits => digits.length === 4 ? +digits : +digits >= 90 ? 1900 + +digits : 2000 + +digits;

// every value the question states for each field
function readTimes(question) {
  const read = Object.fromEntries(['year', ...Object.keys(SPAN)].map(k => [k, new Set()]));
  const add = (key, value) => read[key].add(value);
  const all = pattern => [...question.matchAll(pattern)];
  // what stands before and after a match
  const around = m => [question.slice(0, m.index), question.slice(m.index + m[0].length)];
  for (const [key, values] of Object.entries(PLAIN)) {
    for (const [value, pattern] of Object.entries(values)) if (question.search(pattern) >= 0) add(key, value);
  }
  for (const [, y, , m, d] of all(FULL_DATE)) { add('year', +y); add('month', +m); add('day', +d); }
  for (const found of all(SLASH_DATE)) {
    const [date, m, d] = found;
    if (FRACTIONS.includes(date)) continue;
    add('month', +m);
    add('day', +d);
    const next = around(found)[1].match(DAY_AFTER);
    if (next) add('day', +next[1]);
  }
  const years = [
    ...all(new RegExp(`(?<!\\d)(\\d{4})\\s?년(?!${NOT_YEAR})`, 'g')).map(m => +m[1]),
    ...all(SHORT_YEAR).map(m => fullYear(m[1])),
  ];
  for (const year of years) if (year >= 1990 && year <= 2100) add('year', year);
  const months = [
    ...all(new RegExp(`(?<!\\d)${MONTH}\\s?월(?!\\s?요일)`, 'g')).map(m => [m, +m[1]]),
    ...all(word(`(${KOREAN_MONTHS.join('|')})월`, `${AFTER}|달`)).map(m => [m, KOREAN_MONTHS.indexOf(m[1]) + 1]),
  ];
  for (const [found, month] of months) {
    add('month', month);
    const other = around(found)[0].match(MONTH_BEFORE);
    if (other) add('month', +other[1]);
  }
  for (const found of all(DAY_WORD)) {
    const [head, tail] = around(found), other = head.match(DAY_BEFORE);
    const particle = DAY_PARTICLE.test(question.slice(found.index + found[1].length)) && !AGE.test(head);
    if (!other && !particle && !AFTER_MONTH.test(head)) continue;
    add('day', +found[1]);
    if (other) add('day', +other[1]);
    const next = tail.match(DAY_AFTER);
    if (next) add('day', +next[1]);
  }
  // Two different ones, however they are joined or ruled out, are no condition. Months are all read above.
  const named = {
    day: all(DAY_NAMED).filter(m => !AGE.test(around(m)[0])).map(m => +m[1]),
    year: all(YEAR_NAMED).map(m => fullYear(m[1])).filter(y => y >= 1990 && y <= 2100),
  };
  for (const [key, values] of Object.entries(named)) {
    const together = new Set([...read[key], ...values]);
    if (together.size > 1) read[key] = together;
  }
  return read;
}

// What the model may still say when code read nothing: a typo ("크리스마수") or a way of putting it not listed
// above, and only with something in the question that can mean it. Months, days and seasons come from code alone.
const GROUNDS = {
  year: { this: /올\s*해|금년|이번\s*(?:해|년)/, last: /(?<!재\s?)작년|(?<!지)지난\s*해|전년/, 'before-last': /재\s?작년|지지난\s*해/ },
  event: { christmas: christmas('(?:크|클)리?(?:스|쓰|수)?(?:마|머)(?:스|쓰|수)|성탄|이브(?=(?:날|에는|에도|에|엔|때)*(?![\\p{L}]))|[Xx]-?mas|[Cc]hristmas'), 'new-year': /새해|신정|(?<!\d)0?1\s*월\s*0?1\s*일/ },
  rel: {
    today: /오늘/, yesterday: /어제|어젯/, 'this-week': /이번\s*주|금주/, 'last-week': /(?<!지)(?:지난|저번)\s*주/,
    'this-month': /이번\s*달|(?<!\p{L})이달/u, 'last-month': /(?<!지)(?:지난|저번)\s*달(?!리)/,
  },
};
const grounded = (question, key, value) => key === 'year' && typeof value === 'number'
  ? new RegExp(`(?<!\\d)${value}(?!\\d|\\s?년)`).test(question)
  : !!GROUNDS[key]?.[value] && question.search(GROUNDS[key][value]) >= 0;

// What code read wins. Two different readings of one field ("작년이랑 올해") give no condition on it.
function toWhen(w, question) {
  const said = isObject(w) ? w : {};
  const inRange = Number.isInteger(said.year) && said.year >= 1990 && said.year <= 2100;
  const model = { year: YEARS.includes(said.year) || inRange ? said.year : null };
  for (const [k, v] of Object.entries(SPAN)) model[k] = v.includes(said[k]) ? said[k] : null;
  const when = {};
  for (const [k, read] of Object.entries(readTimes(question))) {
    when[k] = read.size ? read.size > 1 ? null : [...read][0] : grounded(question, k, model[k]) ? model[k] : null;
  }
  return Object.values(when).some(v => v !== null) ? when : null;
}

// Both return undefined for an answer that does not fit.
function toMemo(a, cats) {
  if (!isObject(a) || !Array.isArray(a.cats) || !a.cats.every(isObject)) return;
  return {
    cats: a.cats.slice(0, CATS).map(c => ({
      name: cats.find(k => k.name.trim() === text(c.name))?.name ?? '모름',
      action: ACTIONS.includes(c.action) ? c.action : '기타',
      posture: POSTURES.includes(c.posture) ? c.posture : '기타',
      face: text(c.face), note: text(c.note),
    })),
    place: text(a.place), note: text(a.note),
  };
}

function toQuery(a, cats, question) {
  if (!isObject(a) || !['cats', 'actions', 'postures', 'words'].every(k => Array.isArray(a[k]))) return;
  const unique = values => [...new Set(values.filter(Boolean))];
  const { found, rest } = readNames(question, cats);
  // Only when the question shows none (a typo, say) does the model's word count, and only for one cat: each cat
  // too many hides right photos.
  if (!found.size) {
    const said = new Set(a.cats.map(v => named(cats, text(v))).filter(Boolean));
    if (said.size === 1) said.forEach(c => found.add(c));
  }
  return {
    cats: unique(cats.filter(c => found.has(c)).map(c => c.name)),
    actions: unique(a.actions.filter(v => ASKED_ACTIONS.includes(v))),
    postures: unique(a.postures.filter(v => ASKED_POSTURES.includes(v))),
    words: unique(a.words.map(v => text(v, WORD))).slice(0, WORDS),
    when: toWhen(a.when, rest), // without the names: a cat may be called 가을
  };
}

// Runs fn with a signal that ends it after ms, or when the one given does; the error is the reason. Not with
// AbortSignal.any: nothing holds a time limit inside it, and the first garbage collection takes it away.
async function limited(ms, given, fn) {
  const own = new AbortController(), stop = () => own.abort(given.reason);
  const timer = setTimeout(() => own.abort(new Error('ollama timeout')), ms);
  given?.addEventListener('abort', stop, { once: true });
  if (given?.aborted) stop();
  try {
    own.signal.throwIfAborted();
    return await fn(own.signal);
  } finally {
    clearTimeout(timer);
    given?.removeEventListener('abort', stop);
  }
}

export function createAi({ url, model, fetch = globalThis.fetch, timeoutMs = 20000 }) {
  async function chat(body, signal) {
    let r;
    try {
      r = await fetch(`${url}/api/chat`, { method: 'POST', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: KEEP_ALIVE, ...body, options: { num_ctx: NUM_CTX, ...body.options }, stream: false }) });
      if (r.ok) return (await r.json())?.message?.content;
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      if (e instanceof SyntaxError) return; // its message quotes what was read
      throw new Error(`ollama unreachable: ${e.cause?.code ?? e.name}`);
    }
    throw new Error(`ollama ${r.status}`);
  }

  // One time limit for both tries: whoever asked is waiting no longer than that.
  // given: a signal that they no longer want to know.
  const ask = (messages, format, check, ms, given) => limited(ms, given, async signal => {
    for (let tries = 0; tries < 2; tries++) {
      const content = await chat({ messages, format, options: { temperature: 0 } }, signal);
      let answer;
      try { answer = check(JSON.parse(content)); } catch { /* not JSON */ }
      if (answer) return answer;
    }
    throw new Error('ollama bad answer');
  });

  return {
    describe: (jpeg, cats) => ask(
      [{ role: 'system', content: describePrompt(cats) }, ...describeTurns(jpeg, cats)],
      memoFormat(cats.map(c => c.name)), a => toMemo(a, cats), DESCRIBE_MS),
    // the question goes in as the user's words only, never into the rules
    understand: (question, cats, { signal } = {}) => ask(
      [{ role: 'system', content: understandPrompt(cats) }, { role: 'user', content: question }],
      QUERY_FORMAT, a => toQuery(a, cats, question.normalize()), timeoutMs, signal),
    // loads the model before the first question and keeps it there for a while
    async warm() { await limited(WARM_MS, null, signal => chat({ messages: [] }, signal)); },
  };
}
