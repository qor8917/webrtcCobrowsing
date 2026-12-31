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
  cats: list(str), actions: list(oneOf(ACTIONS)), postures: list(oneOf(POSTURES)), words: list(str),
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

const understandPrompt = cats => `가족이 고양이 사진을 찾는 말을 조건으로 바꿔라. 오타는 고쳐서 이해해라. 말하지 않은 조건은 비워라.
우리 고양이: ${cats.map(c => c.nicknames.length ? `${c.name}(별명: ${c.nicknames.join(', ')})` : c.name).join(', ')}
고를 수 있는 행동: ${ACTIONS.join(', ')}
고를 수 있는 자세: ${POSTURES.join(', ')}
목록으로 나타낼 수 없는 모습만 words에 짧은 낱말로 적어라. 날짜는 계산하지 말고 말한 그대로 when에 나눠 적어라.
when의 year는 올해 this, 작년 last, 재작년 before-last, 연도를 말했으면 그 숫자다. season은 봄 spring, 여름 summer, 가을 autumn, 겨울 winter. event는 크리스마스 christmas, 새해 new-year. rel은 오늘 today, 어제 yesterday, 이번 주 this-week, 지난주 last-week, 이번 달 this-month, 지난달 last-month.`;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = TEXT) => typeof v === 'string' ? v.trim().slice(0, max) : '';

// a name with a stray space is still that cat
const named = (cats, said) => cats.find(c => [c.name, ...c.nicknames ?? []].some(n => n.trim() === said));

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

function toWhen(w) {
  if (!isObject(w)) return null;
  const inRange = Number.isInteger(w.year) && w.year >= 1990 && w.year <= 2100;
  const when = { year: YEARS.includes(w.year) || inRange ? w.year : null };
  for (const [k, v] of Object.entries(SPAN)) when[k] = v.includes(w[k]) ? w[k] : null;
  return Object.values(when).some(v => v !== null) ? when : null;
}

function toQuery(a, cats) {
  if (!isObject(a) || !['cats', 'actions', 'postures', 'words'].every(k => Array.isArray(a[k]))) return;
  const unique = values => [...new Set(values.filter(Boolean))];
  return {
    cats: unique(a.cats.map(said => named(cats, text(said))?.name)),
    actions: unique(a.actions.filter(v => ACTIONS.includes(v))),
    postures: unique(a.postures.filter(v => POSTURES.includes(v))),
    words: unique(a.words.map(v => text(v, WORD))).slice(0, WORDS),
    when: toWhen(a.when),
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
      QUERY_FORMAT, a => toQuery(a, cats), timeoutMs),
    // loads the model before the first question and keeps it there for a while
    async warm() { await chat({ messages: [] }, AbortSignal.timeout(WARM_MS)); },
  };
}
