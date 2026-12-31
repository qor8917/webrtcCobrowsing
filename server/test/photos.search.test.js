import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesWhen, todayInSeoul, labelOf } from '../photos/when.js';
import { search } from '../photos/search.js';

const C = o => ({ year: null, month: null, day: null, season: null, event: null, rel: null, ...o });
const Q = o => ({ cats: [], actions: [], postures: [], words: [], when: null, ...o });
const cat = (name, o = {}) => ({ name, action: '쉬기', posture: '앉음', face: '눈을 뜸', note: '', ...o });
const photo = (id, takenOn, cats, o = {}) => ({ id, takenOn, state: 'done', edited: false, memo: { cats, place: '', note: '' }, ...o });
const placed = (id, takenOn, cats, place, note = '') => ({ ...photo(id, takenOn, cats), memo: { cats, place, note } });
const TODAY = '2026-12-31';

// which of these days fit
const fits = (when, today, days) => days.filter(d => matchesWhen(d, C(when), today));

test('작년 크리스마스는 작년 12월 24, 25일', () => {
  const w = C({ year: 'last', event: 'christmas' });
  assert.equal(matchesWhen('2025-12-24', w, TODAY), true);
  assert.equal(matchesWhen('2025-12-25', w, TODAY), true);
  assert.equal(matchesWhen('2025-12-23', w, TODAY), false);
  assert.equal(matchesWhen('2025-12-26', w, TODAY), false);
  assert.equal(matchesWhen('2026-12-25', w, TODAY), false);
});

test('한국의 1월 1일 새벽에 말한 작년은 방금 지난 해', () => {
  const today = todayInSeoul(new Date('2026-12-31T15:30:00Z'));
  assert.deepEqual(fits({ year: 'last', event: 'christmas' }, today, ['2025-12-25', '2026-12-25']), ['2026-12-25']);
});

test('25일이라고 말하면 25일만', () => {
  assert.deepEqual(fits({ month: 12, day: 25 }, TODAY, ['2025-12-24', '2025-12-25', '2026-12-25', '2026-11-25']), ['2025-12-25', '2026-12-25']);
});

test('해를 말하지 않으면 모든 해', () => {
  assert.deepEqual(fits({ event: 'christmas' }, TODAY, ['2024-12-24', '2025-12-25']), ['2024-12-24', '2025-12-25']);
});

test('해, 달, 날은 따로도 함께도 맞아야 한다', () => {
  const days = ['2024-03-05', '2025-03-05', '2025-03-06', '2025-04-05', '2026-03-05'];
  assert.deepEqual(fits({ month: 3 }, TODAY, days), ['2024-03-05', '2025-03-05', '2025-03-06', '2026-03-05']);
  assert.deepEqual(fits({ day: 5 }, TODAY, days), ['2024-03-05', '2025-03-05', '2025-04-05', '2026-03-05']);
  assert.deepEqual(fits({ year: 'last', month: 3, day: 5 }, TODAY, days), ['2025-03-05']);
  assert.deepEqual(fits({ year: 2024 }, TODAY, days), ['2024-03-05']);
  assert.deepEqual(fits({ year: 'before-last' }, TODAY, days), ['2024-03-05']);
  assert.deepEqual(fits({ year: 'this' }, TODAY, days), ['2026-03-05']);
});

test('새해는 1월 1일', () => {
  assert.deepEqual(fits({ year: 'this', event: 'new-year' }, TODAY, ['2025-01-01', '2026-01-01', '2026-01-02', '2026-12-31']), ['2026-01-01']);
});

test('윤날', () => {
  assert.deepEqual(fits({ month: 2, day: 29 }, TODAY, ['2024-02-29', '2024-02-28', '2025-02-28', '2025-03-01']), ['2024-02-29']);
  assert.deepEqual(fits({ rel: 'yesterday' }, '2024-03-01', ['2024-02-28', '2024-02-29']), ['2024-02-29']);
  assert.deepEqual(fits({ rel: 'yesterday' }, '2025-03-01', ['2025-02-28']), ['2025-02-28']);
});

test('있을 수 없는 때는 아무것도 맞지 않고 오류도 없다', () => {
  const days = ['2025-02-28', '2025-03-02', '2025-12-25', '2026-12-31'];
  for (const w of [{ month: 2, day: 30 }, { event: 'christmas', month: 3 }, { event: 'new-year', season: 'summer' },
    { rel: 'today', year: 'last' }, { season: 'spring', month: 12 }, { year: 2099 }]) assert.deepEqual(fits(w, TODAY, days), []);
});

test('계절', () => {
  const days = ['2025-02-28', '2025-03-01', '2025-05-31', '2025-06-01', '2025-08-31', '2025-09-01', '2025-11-30', '2025-12-01'];
  assert.deepEqual(fits({ season: 'spring' }, TODAY, days), ['2025-03-01', '2025-05-31']);
  assert.deepEqual(fits({ season: 'summer' }, TODAY, days), ['2025-06-01', '2025-08-31']);
  assert.deepEqual(fits({ season: 'autumn' }, TODAY, days), ['2025-09-01', '2025-11-30']);
  assert.deepEqual(fits({ year: 'last', season: 'spring' }, TODAY, days), ['2025-03-01', '2025-05-31']);
});

const WINTERS = ['2024-02-10', '2024-12-10', '2025-01-10', '2025-12-01', '2026-02-28', '2026-03-01', '2026-12-05', '2027-01-05'];

test('작년 겨울은 작년 12월부터 올해 2월까지', () => {
  assert.deepEqual(fits({ year: 'last', season: 'winter' }, TODAY, WINTERS), ['2025-12-01', '2026-02-28']);
  assert.deepEqual(fits({ year: 'before-last', season: 'winter' }, TODAY, WINTERS), ['2024-12-10', '2025-01-10']);
  assert.deepEqual(fits({ year: 2025, season: 'winter' }, TODAY, WINTERS), ['2025-12-01', '2026-02-28']);
  // asked in January the same rule gives the winter that is going on
  assert.deepEqual(fits({ year: 'last', season: 'winter' }, '2027-01-15', WINTERS), ['2026-12-05', '2027-01-05']);
});

test('올해 겨울은 가장 최근에 시작한 겨울', () => {
  const w = { year: 'this', season: 'winter' };
  assert.deepEqual(fits(w, '2026-12-31', WINTERS), ['2026-12-05', '2027-01-05']);
  assert.deepEqual(fits(w, '2027-01-15', WINTERS), ['2026-12-05', '2027-01-05']);
  assert.deepEqual(fits(w, '2027-02-28', WINTERS), ['2026-12-05', '2027-01-05']);
  assert.deepEqual(fits(w, '2026-05-01', WINTERS), ['2025-12-01', '2026-02-28']);
});

test('올해의 아직 오지 않은 때는 가장 최근에 시작한 것', () => {
  const days = ['2025-03-05', '2025-12-24', '2026-03-05', '2026-12-10', '2026-12-25', '2027-01-02'];
  const xmas = { year: 'this', event: 'christmas' };
  assert.deepEqual(fits(xmas, '2026-12-31', days), ['2026-12-25']);
  assert.deepEqual(fits(xmas, '2027-01-03', days), ['2026-12-25']);
  assert.deepEqual(fits(xmas, '2026-12-24', days), ['2026-12-25']);
  assert.deepEqual(fits(xmas, '2026-12-23', days), ['2025-12-24']);
  assert.deepEqual(fits({ year: 'this', month: 12 }, '2027-01-03', days), ['2026-12-10', '2026-12-25']);
  assert.deepEqual(fits({ year: 'this', month: 12 }, '2026-12-01', days), ['2026-12-10', '2026-12-25']);
  assert.deepEqual(fits({ year: 'this', month: 3, day: 5 }, '2027-01-03', days), ['2026-03-05']);
  assert.deepEqual(fits({ year: 'this', month: 1 }, '2027-01-03', days), ['2027-01-02']);
  // 'last' and a year said in numbers stay as said
  assert.deepEqual(fits({ year: 'last', event: 'christmas' }, '2027-01-03', days), ['2026-12-25']);
  assert.deepEqual(fits({ year: 2027, event: 'christmas' }, '2027-01-03', days), []);
});

test('해 없는 겨울은 모든 겨울', () => {
  for (const today of ['2026-12-31', '2027-01-15']) {
    assert.deepEqual(fits({ season: 'winter' }, today, WINTERS), WINTERS.filter(d => d !== '2026-03-01'));
  }
});

test('겨울과 함께 말한 달과 날도 그 겨울 안에서', () => {
  assert.deepEqual(fits({ year: 'last', season: 'winter', month: 1 }, TODAY, ['2025-01-10', '2026-01-10']), ['2026-01-10']);
  assert.deepEqual(fits({ year: 'last', season: 'winter', event: 'new-year' }, TODAY, ['2025-01-01', '2026-01-01']), ['2026-01-01']);
});

test('오늘, 어제, 지난달', () => {
  assert.deepEqual(fits({ rel: 'today' }, '2027-01-01', ['2026-12-31', '2027-01-01']), ['2027-01-01']);
  assert.deepEqual(fits({ rel: 'yesterday' }, '2027-01-01', ['2026-12-31', '2027-01-01']), ['2026-12-31']);
  const days = ['2025-12-15', '2026-11-30', '2026-12-01', '2026-12-31', '2027-01-01'];
  assert.deepEqual(fits({ rel: 'last-month' }, '2027-01-20', days), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(fits({ rel: 'this-month' }, '2027-01-20', days), ['2027-01-01']);
});

test('주는 월요일에 시작하고 새해를 걸쳐도 한 주다', () => {
  // 2027-01-01 is a Friday, its week began on 2026-12-28
  const days = ['2026-12-20', '2026-12-21', '2026-12-27', '2026-12-28', '2027-01-03', '2027-01-04'];
  assert.deepEqual(fits({ rel: 'this-week' }, '2027-01-01', days), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(fits({ rel: 'last-week' }, '2027-01-01', days), ['2026-12-21', '2026-12-27']);
  // Sunday still belongs to the week that began on Monday, and Monday starts a new one
  assert.deepEqual(fits({ rel: 'this-week' }, '2027-01-03', days), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(fits({ rel: 'this-week' }, '2027-01-04', days), ['2027-01-04']);
});

test('한국의 새해 첫날 새벽', () => {
  assert.equal(todayInSeoul(new Date('2026-12-31T15:30:00Z')), '2027-01-01');
  assert.equal(todayInSeoul(new Date('2026-12-31T14:59:59Z')), '2026-12-31');
});

test('날짜 없는 사진은 날짜를 물으면 나오지 않는다', () => {
  assert.equal(matchesWhen(null, C({ event: 'christmas' }), TODAY), false);
  assert.equal(matchesWhen(null, C({ month: 1 }), TODAY), false);
  // no date asked
  assert.equal(matchesWhen(null, C(), TODAY), true);
  assert.equal(matchesWhen(null, null, TODAY), true);
});

test('어떻게 알아들었는지 짧게', () => {
  const label = o => labelOf(C(o), TODAY);
  assert.equal(label({ year: 'last', event: 'christmas' }), '작년 크리스마스');
  assert.equal(label({ year: 2021, season: 'winter' }), '2021년 겨울');
  assert.equal(label({ year: 'before-last', month: 12, day: 25 }), '재작년 12월 25일');
  assert.equal(label({ year: 'this', event: 'new-year' }), '올해 새해');
  assert.equal(label({ rel: 'last-week' }), '지난주');
  assert.equal(labelOf(null, TODAY), '');
});

test('올해라고 해도 지난해를 찾았으면 작년이라고 적는다', () => {
  const label = o => labelOf(C(o), '2027-01-03');
  assert.equal(label({ year: 'this', event: 'christmas' }), '작년 크리스마스');
  assert.equal(label({ year: 'this', month: 12 }), '작년 12월');
  assert.equal(label({ year: 'this', month: 1 }), '올해 1월');
  assert.equal(label({ year: 'this', season: 'winter' }), '올해 겨울');
});

test('까미 하품: 나비가 하품하고 까미는 자는 사진은 딱 맞음이 아니다', () => {
  const mixed = photo(1, '2026-01-01', [cat('나비', { action: '하품' }), cat('까미', { action: '잠' })]);
  const right = photo(2, '2025-01-01', [cat('까미', { action: '하품' })]);
  const q = Q({ cats: ['까미'], actions: ['하품'] });
  assert.deepEqual(search([mixed, right], q, TODAY), { exact: true, ids: [2] });
  // nor is it a near match while a photo of 까미 alone shows nothing closer: the name still holds
  assert.deepEqual(search([mixed], q, TODAY), { exact: false, ids: [1] });
});

test('행동과 자세는 한 마리가 모두 맞아야 하고, 여러 값은 그중 하나면 된다', () => {
  const split = photo(1, '2026-01-01', [cat('나비', { action: '잠' }), cat('까미', { posture: '식빵' })]);
  const one = photo(2, '2025-01-01', [cat('나비', { action: '잠', posture: '식빵' })]);
  assert.deepEqual(search([split, one], Q({ actions: ['잠'], postures: ['식빵'] }), TODAY), { exact: true, ids: [2] });
  assert.deepEqual(search([split, one], Q({ actions: ['하품', '잠'] }), TODAY), { exact: true, ids: [1, 2] });
  assert.deepEqual(search([split, one], Q({ postures: ['기지개', '식빵'] }), TODAY), { exact: true, ids: [1, 2] });
});

test('나비와 까미를 함께 물으면 둘 다 나온 사진만', () => {
  const both = photo(1, '2025-01-01', [cat('나비'), cat('까미')]);
  const photos = [both, photo(2, '2026-01-01', [cat('나비')]), photo(3, '2026-01-01', [cat('까미')])];
  assert.deepEqual(search(photos, Q({ cats: ['나비', '까미'] }), TODAY), { exact: true, ids: [1] });
});

test('둘이 자는 사진은 둘 다 자야 딱 맞음', () => {
  const one = photo(1, '2026-01-01', [cat('나비', { action: '잠' }), cat('까미')]);
  const two = photo(2, '2025-01-01', [cat('나비', { action: '잠' }), cat('까미', { action: '잠' })]);
  const q = Q({ cats: ['나비', '까미'], actions: ['잠'] });
  assert.deepEqual(search([one, two], q, TODAY), { exact: true, ids: [2] });
  assert.deepEqual(search([one], q, TODAY), { exact: false, ids: [1] });
});

test('모름인 고양이는 이름으로 찾지 않고, 모름과 기타는 조건에 맞지 않는다', () => {
  const unknown = photo(1, '2026-01-01', [cat('모름', { action: '잠' })]);
  assert.deepEqual(search([unknown], Q({ cats: ['나비'] }), TODAY), { exact: false, ids: [] });
  assert.deepEqual(search([unknown], Q({ actions: ['잠'] }), TODAY), { exact: true, ids: [1] });
  const vague = photo(2, '2026-01-01', [cat('나비', { action: '모름', posture: '기타', face: '모름' })], {});
  for (const o of [{ actions: ['모름'] }, { postures: ['기타'] }, { words: ['모름'] }]) {
    assert.deepEqual(search([vague], Q(o), TODAY), { exact: false, ids: [] });
  }
});

test('딱 맞는 것이 없으면 이름과 날짜는 지키고 모습이 하나라도 맞는 것', () => {
  const photos = [
    photo(1, '2025-12-25', [cat('나비', { action: '잠' })]),
    photo(2, '2025-12-25', [cat('나비', { posture: '식빵' })]),
    photo(3, '2025-12-25', [cat('나비')]),
    photo(4, '2025-12-25', [cat('까미', { action: '잠', posture: '식빵' })]),
    photo(5, '2024-12-25', [cat('나비', { action: '잠', posture: '식빵' })]),
  ];
  const q = Q({ cats: ['나비'], actions: ['잠'], postures: ['식빵'], when: C({ year: 'last' }) });
  assert.deepEqual(search(photos, q, TODAY), { exact: false, ids: [2, 1] });
});

test('아무도 뜻하지 않은 낱말이 사진을 감추지 않는다', () => {
  const photos = [photo(1, '2025-12-25', [cat('나비', { action: '잠' })]), photo(2, '2025-12-25', [cat('나비')])];
  assert.deepEqual(search(photos, Q({ cats: ['나비'], actions: ['잠'], words: ['엄마'] }), TODAY), { exact: false, ids: [1] });
  // no look fits at all: name and date alone
  for (const o of [{ cats: ['나비'] }, { when: C({ year: 'last' }) }]) {
    assert.deepEqual(search(photos, Q({ ...o, words: ['엄마'] }), TODAY), { exact: false, ids: [2, 1] });
  }
  // nothing but looks to go by
  assert.deepEqual(search(photos, Q({ words: ['엄마'] }), TODAY), { exact: false, ids: [] });
  assert.deepEqual(search(photos, Q({ words: ['엄마'], when: C() }), TODAY), { exact: false, ids: [] });
  // the name and the date are never given up
  assert.deepEqual(search(photos, Q({ cats: ['까미'], words: ['엄마'] }), TODAY), { exact: false, ids: [] });
  assert.deepEqual(search(photos, Q({ words: ['엄마'], when: C({ year: 2001 }) }), TODAY), { exact: false, ids: [] });
});

test('조건이 이름이나 날짜뿐이면 맞는 것 모두, 최근 것부터', () => {
  const photos = [
    photo(1, null, [cat('나비')]), photo(2, '2025-01-01', [cat('나비')]), photo(3, '2026-01-01', [cat('나비')]),
    photo(4, '2025-01-01', [cat('나비')]), photo(5, null, [cat('나비')]),
  ];
  assert.deepEqual(search(photos, Q({ cats: ['나비'] }), TODAY), { exact: true, ids: [3, 4, 2, 5, 1] });
  assert.deepEqual(search(photos, Q({ when: C({ year: 'last' }) }), TODAY), { exact: true, ids: [4, 2] });
  assert.deepEqual(search(photos, Q(), TODAY), { exact: true, ids: [3, 4, 2, 5, 1] });
  assert.deepEqual(search([], Q(), TODAY), { exact: false, ids: [] });
});

test('분석이 끝나지 않은 사진은 나오지 않는다', () => {
  const photos = [
    photo(1, '2026-01-01', [cat('나비')], { state: 'waiting', memo: null }),
    photo(2, '2026-01-01', [cat('나비')], { state: 'failed', memo: null }),
    photo(3, '2026-01-01', [cat('나비')], { state: 'waiting' }),
  ];
  assert.deepEqual(search(photos, Q(), TODAY), { exact: false, ids: [] });
});

test('낱말은 띄어쓰기를 무시하고 표정, 설명, 장소에서 찾는다', () => {
  const photos = [
    placed(1, '2026-01-04', [cat('나비')], '창가'),
    photo(2, '2026-01-03', [cat('나비', { face: '입을 크게 벌림' })]),
    photo(3, '2026-01-02', [cat('나비', { note: '상자 안에 있다.' })]),
    placed(4, '2026-01-01', [cat('나비')], '', '바구니가 보인다.'),
  ];
  const ids = word => search(photos, Q({ words: [word] }), TODAY).ids;
  assert.deepEqual(ids('창 가'), [1]);
  assert.deepEqual(ids('크게벌림'), [2]);
  assert.deepEqual(ids('상자'), [3]);
  assert.deepEqual(ids('바구니'), [4]);
});

test('낱말은 모두 같은 고양이에게 있거나 사진 전체에 있어야 딱 맞음', () => {
  const split = photo(1, '2026-01-02', [cat('나비', { note: '상자' }), cat('까미', { note: '리본' })]);
  const whole = placed(2, '2026-01-01', [cat('나비', { note: '상자' })], '거실', '리본이 있다');
  assert.deepEqual(search([split, whole], Q({ words: ['상자', '리본'] }), TODAY), { exact: true, ids: [2] });
  // another cat's look does not stand for the one asked
  assert.deepEqual(search([split], Q({ cats: ['까미'], words: ['상자'], actions: ['쉬기'] }), TODAY), { exact: false, ids: [1] });
  // the place is found even where no cat was written down
  assert.deepEqual(search([placed(3, null, [], '소파')], Q({ words: ['소파'] }), TODAY), { exact: true, ids: [3] });
});

test('만 장에서 1초 안에 찾는다', () => {
  const photos = Array.from({ length: 10000 }, (_, i) => placed(i + 1, `20${20 + i % 7}-12-${String(1 + i % 28).padStart(2, '0')}`,
    [cat('나비', { note: '소파에서 쉬고 있다. '.repeat(5) }), cat('까미', { action: '잠' })], '거실 소파', '둘이 소파에 있다.'));
  const q = Q({ cats: ['나비'], actions: ['잠'], words: ['없는 낱말'], when: C({ season: 'winter' }) });
  const start = performance.now();
  const { ids } = search(photos, q, TODAY);
  assert.ok(performance.now() - start < 1000);
  assert.equal(ids.length, 10000);
});
