// The grading arithmetic, apart from the page so that it can be tested. The page keeps in the browser:
//   photos[file name] = { memo, error, marks: [{ who, action, posture }], dark, missed }
//   questions = [{ question, query, error, right, ms }], ms.describe = [...]
// A mark is true, false, or undefined while ungraded.

// A memo (or what went wrong) for a photo. Grades of an earlier try do not carry over: a cat added as missed
// then would be counted twice.
export function arrived(p, { memo = null, error }) {
  p.memo = memo;
  p.error = error;
  // a cat the model could not name counts as wrong until the owner says otherwise
  p.marks = (memo?.cats ?? []).map(c => c.name === '모름' ? { who: false } : {});
  if (memo) p.missed = 0;
}

// Before new memos for all photos: every memo goes with its grades at once, so that a run cut short leaves none of the
// old ones beside new grades. Questions stay. score.json keeps the last results until something is graded again.
export function forgetMemos(state) {
  for (const p of Object.values(state.photos)) Object.assign(p, { memo: null, error: undefined, marks: [], missed: 0 });
  state.ms.describe = [];
  state.graded = false;
}

// What score.json gets, over the photos in the folder now: numbers only.
export function tallies(names, state) {
  const t = () => ({ graded: 0, right: 0 });
  const score = {
    who: { bright: t(), dark: t() }, action: t(), posture: t(), questions: t(),
    ms: { describe: state.ms.describe, understand: state.questions.map(q => q.ms) },
    ungraded: { photos: 0, questions: 0 },
  };
  const add = (into, v) => {
    if (v === undefined) return false;
    into.graded++;
    into.right += v ? 1 : 0;
    return true;
  };
  for (const name of names) {
    const p = state.photos[name];
    if (!p?.memo && !p?.missed) { score.ungraded.photos++; continue; }
    const who = score.who[p.dark ? 'dark' : 'bright'];
    let complete = true;
    for (const m of p.marks) {
      for (const [into, v] of [[who, m.who], [score.action, m.action], [score.posture, m.posture]]) if (!add(into, v)) complete = false;
    }
    for (let i = 0; i < p.missed; i++) for (const into of [who, score.action, score.posture]) add(into, false);
    if (!complete) score.ungraded.photos++;
  }
  for (const q of state.questions) if (!add(score.questions, q.right)) score.ungraded.questions++;
  return score;
}

export const median = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// true passed, false did not, null not yet: nothing is judged while something is left to grade
export function verdicts({ who, action, posture, questions, ms, ungraded }) {
  const rate = (t, percent, ready) => ready && t.graded ? t.right * 100 >= t.graded * percent : null;
  return {
    who: rate(who.bright, 90, !ungraded.photos),
    action: rate(action, 70, !ungraded.photos),
    posture: rate(posture, 70, !ungraded.photos),
    questions: rate(questions, 90, questions.graded >= 20 && !ungraded.questions),
    time: ms.understand.length >= 20 ? median(ms.understand) <= 5000 && Math.max(...ms.understand) <= 10000 : null,
  };
}
