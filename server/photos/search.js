// Finds the photos a question asks for among the memos. Names and the date are never given up; how a cat looks may be,
// when nothing fits all of it, because the model sometimes adds a word nobody meant.
import { matchesWhen } from './when.js';

// things to write in a memo, not to find by
const VAGUE = ['모름', '기타'];
const squeeze = s => s.replace(/\s+/g, '');
const known = v => !!v && !VAGUE.includes(v);
const has = (texts, word) => texts.some(t => known(t) && squeeze(t).includes(word));

// Each thing asked about looks, as a test of one cat in one photo. Several actions, or postures, mean any of them;
// every word is a condition of its own, and may also be found in what was written about the whole photo.
function looksOf({ actions, postures, words }) {
  const oneOf = (key, asked) => cat => known(cat[key]) && asked.includes(cat[key]);
  return [
    ...actions.length ? [oneOf('action', actions)] : [],
    ...postures.length ? [oneOf('posture', postures)] : [],
    ...words.map(squeeze).filter(Boolean).map(w => (cat, memo) => has([cat.face, cat.note, memo.place, memo.note], w)),
  ];
}

// The cats asked about, each with its entries in the memo (a model can give two the same name). Without a name any
// cat will do; a photo with none written down can still match by its place.
function askedCats(memo, names) {
  if (names.length) return names.map(n => memo.cats.filter(c => c.name === n));
  return [memo.cats.length ? memo.cats : [{}]];
}

const newestFirst = (a, b) => (b.takenOn ?? '').localeCompare(a.takenOn ?? '') || b.id - a.id;

export function search(photos, query, today) {
  const names = [...new Set(query.cats)];
  const looks = looksOf(query);
  const dated = !!query.when && Object.values(query.when).some(v => v !== null);

  const kept = photos
    .filter(p => p.state === 'done' && p.memo && matchesWhen(p.takenOn, query.when, today))
    .map(p => ({ ...p, asked: askedCats(p.memo, names) }))
    .filter(p => p.asked.every(entries => entries.length))
    .sort(newestFirst);
  const answer = (exact, found) => ({ exact, ids: found.map(p => p.id) });

  // all looks on one and the same cat, and so for each cat named
  const exact = kept.filter(p => p.asked.every(entries => entries.some(c => looks.every(fits => fits(c, p.memo)))));
  if (exact.length) return answer(true, exact);
  if (!looks.length) return answer(false, []);

  const near = kept.filter(p => p.asked.flat().some(c => looks.some(fits => fits(c, p.memo))));
  if (near.length) return answer(false, near);
  return answer(false, names.length || dated ? kept : []);
}
