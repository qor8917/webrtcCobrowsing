import { ACTIONS, POSTURES } from './vocab.js';

// Hands photos and questions to the model (Ollama on this PC). A JSON schema goes with each request, but the answer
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

const memoFormat = names => obj({
  cats: list(obj({ name: oneOf([...names, '모름']), action: oneOf(ACTIONS), posture: oneOf(POSTURES), face: str, note: str })),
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
고양이마다 따로 적어라. 생김새가 맞는지 확실하지 않으면 이름을 "모름"으로 적어라.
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

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = TEXT) => typeof v === 'string' ? v.trim().slice(0, max) : '';

// a name with a stray space is still that cat
const named = (cats, said) => cats.find(c => [c.name, ...c.nicknames ?? []].some(n => n.trim() === said));

// The model loses names, so they are also looked for in the question. A name counts when it starts a word and only
// particles follow it: "까망이랑" is that cat, "나비넥타이" is not. Longest first, each found name taken out.
const TAIL = '(?:이|가|는|은|도|를|을|랑|하고|와|과|의|야|아|만|한테|에게|네|들|까지|부터|처럼|보다|나|요|사진)*';
const BOTH = /(?<![\p{L}\p{N}])(?:둘이|둘\s*다)/u;
// "together" only as a word of its own: not after "with something", not about looking at the photos together
const TOGETHER = /(?<![\p{L}\p{N}])(?<!(?:랑|와|과|하고)\s*)(?:같이|함께)(?!\s*(?:보자|볼|봐|봅|보여|보고\s*싶))/u;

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
  if (cats.length === 2 && (BOTH.test(question) || !found.size && TOGETHER.test(question))) cats.forEach(c => found.add(c));
  return { found, rest };
}

// A time condition is kept only when the question has a word that can mean it: the model adds "this year" and
// "today" to questions that say nothing about time.
const WORDS_FOR = {
  year: { this: /올\s*(?:해|봄|여름|가을|겨울|크리스마스)|금년|이번\s*(?:해|년)/, last: /(?<!재\s?)작년|(?<!지)지난\s*해|전년/, 'before-last': /재\s?작년|지지난\s*해/ },
  season: { spring: /(?:^|[^\p{L}]|지난|작년|올|해|초|늦|이번)봄/u, summer: /여름/, autumn: /가을/, winter: /겨울/ },
  event: { christmas: /크리스|성탄|x-?mas|christmas/i, 'new-year': /새해|신정|(?<!\d)0?1\s*월\s*0?1\s*일/ },
  rel: {
    today: /오늘/, yesterday: /어제|어젯/, 'this-week': /이번\s*주|금주/, 'last-week': /(?<!지)(?:지난|저번)\s*주/,
    'this-month': /이번\s*달|(?<!\p{L})이달/u, 'last-month': /(?<!지)(?:지난|저번)\s*달/,
  },
};
const MONTHS = ['일', '이', '삼', '사', '오', '유', '칠', '팔', '구', '시', '십일', '십이'];

function says(question, key, value) {
  if (key === 'month') return new RegExp(`(?<!\\d)0?${value}\\s*월|(?<!십)${MONTHS[value - 1]}월`).test(question);
  if (key === 'day') return new RegExp(`(?<!\\d)0?${value}\\s*일`).test(question);
  if (key === 'year' && typeof value === 'number') {
    return new RegExp(`(?<!\\d)(?:${value}(?!\\d)|${String(value % 100).padStart(2, '0')}\\s*년)`).test(question);
  }
  return WORDS_FOR[key][value].test(question);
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

function toWhen(w, question) {
  if (!isObject(w)) return null;
  const inRange = Number.isInteger(w.year) && w.year >= 1990 && w.year <= 2100;
  const when = { year: YEARS.includes(w.year) || inRange ? w.year : null };
  for (const [k, v] of Object.entries(SPAN)) when[k] = v.includes(w[k]) ? w[k] : null;
  for (const [k, v] of Object.entries(when)) if (v !== null && !says(question, k, v)) when[k] = null;
  return Object.values(when).some(v => v !== null) ? when : null;
}

function toQuery(a, cats, question) {
  if (!isObject(a) || !['cats', 'actions', 'postures', 'words'].every(k => Array.isArray(a[k]))) return;
  const unique = values => [...new Set(values.filter(Boolean))];
  const { found, rest } = readNames(question, cats);
  for (const said of a.cats) found.add(named(cats, text(said)));
  return {
    cats: unique(cats.filter(c => found.has(c)).map(c => c.name)),
    actions: unique(a.actions.filter(v => ASKED_ACTIONS.includes(v))),
    postures: unique(a.postures.filter(v => ASKED_POSTURES.includes(v))),
    words: unique(a.words.map(v => text(v, WORD))).slice(0, WORDS),
    when: toWhen(a.when, rest), // without the names: a cat may be called 가을
  };
}

export function createAi({ url, model, fetch = globalThis.fetch, timeoutMs = 20000 }) {
  async function chat(body, signal) {
    let r;
    try {
      r = await fetch(`${url}/api/chat`, { method: 'POST', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: KEEP_ALIVE, ...body, options: { num_ctx: NUM_CTX, ...body.options }, stream: false }) });
      if (r.ok) return (await r.json())?.message?.content;
    } catch (e) {
      if (signal.aborted) throw new Error('ollama timeout');
      if (e instanceof SyntaxError) return; // its message quotes what was read
      throw new Error(`ollama unreachable: ${e.cause?.code ?? e.name}`);
    }
    throw new Error(`ollama ${r.status}`);
  }

  // One time limit for both tries: whoever asked is waiting no longer than that.
  async function ask(messages, format, check, ms) {
    const signal = AbortSignal.timeout(ms);
    for (let tries = 0; tries < 2; tries++) {
      const content = await chat({ messages, format, options: { temperature: 0 } }, signal);
      let answer;
      try { answer = check(JSON.parse(content)); } catch { /* not JSON */ }
      if (answer) return answer;
    }
    throw new Error('ollama bad answer');
  }

  return {
    describe: (jpeg, cats) => ask(
      [{ role: 'system', content: describePrompt(cats) }, { role: 'user', content: '이 사진을 기록해라.', images: [jpeg.toString('base64')] }],
      memoFormat(cats.map(c => c.name)), a => toMemo(a, cats), DESCRIBE_MS),
    // the question goes in as the user's words only, never into the rules
    understand: (question, cats) => ask(
      [{ role: 'system', content: understandPrompt(cats) }, { role: 'user', content: question }],
      QUERY_FORMAT, a => toQuery(a, cats, question.normalize()), timeoutMs),
    // loads the model before the first question and keeps it there for a while
    async warm() { await chat({ messages: [] }, AbortSignal.timeout(WARM_MS)); },
  };
}
