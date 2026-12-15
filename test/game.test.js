const test = require('node:test');
const assert = require('node:assert');
const G = require('../public/js/game.js');

const teams = [
  { id: 't1', score: 50 }, { id: 't2', score: 20 }, { id: 't3', score: 20 }, { id: 't4', score: 80 },
];

test('every round wheel has 8 wedges', () => {
  for (let r = 1; r <= 5; r++) assert.equal(G.buildWheel(r).length, 8);
});

test('normal, double, triple', () => {
  const results = { t1: true, t2: false, t3: true, t4: false };
  assert.deepEqual(G.scoreQuestion({ modifier: 'normal', value: 10, results }, teams, 20).deltas, { t1: 10, t2: 0, t3: 10, t4: 0 });
  assert.deepEqual(G.scoreQuestion({ modifier: 'double', value: 20, results }, teams, 20).deltas, { t1: 40, t2: 0, t3: 40, t4: 0 });
  assert.deepEqual(G.scoreQuestion({ modifier: 'triple', value: 10, results }, teams, 20).deltas, { t1: 30, t2: 0, t3: 30, t4: 0 });
});

test('wrong answers lose, including blanks', () => {
  const results = { t1: true, t2: false };
  assert.deepEqual(G.scoreQuestion({ modifier: 'wronglose', value: 15, results }, teams, 20).deltas, { t1: 15, t2: -15, t3: -15, t4: -15 });
});

test('fastest finger only pays the first correct team', () => {
  const results = { t1: true, t3: true };
  assert.deepEqual(G.scoreQuestion({ modifier: 'fastest', value: 10, results, firstTeamId: 't3' }, teams, 20).deltas, { t1: 0, t2: 0, t3: 20, t4: 0 });
});

test('underdog triples all tied last-place teams', () => {
  const ids = G.lastPlaceIds(teams);
  assert.deepEqual(ids, ['t2', 't3']);
  const results = { t1: true, t2: true, t3: false };
  assert.deepEqual(G.scoreQuestion({ modifier: 'underdog', value: 10, results, underdogIds: ids }, teams, 20).deltas, { t1: 10, t2: 30, t3: 0, t4: 0 });
});

test('jackpot: usual points plus the pot split, rounded up to nearest 5', () => {
  const r = G.scoreQuestion({ modifier: 'jackpot', value: 10, results: { t1: true, t2: true, t3: true } }, teams, 35);
  assert.deepEqual(r.deltas, { t1: 25, t2: 25, t3: 25, t4: 0 });
  assert.equal(r.jackpotPaid, 35);
  const none = G.scoreQuestion({ modifier: 'jackpot', value: 10, results: {} }, teams, 35);
  assert.equal(none.jackpotPaid, 0);
});

test('heat bonus caps at +15', () => {
  const s = G.DEFAULT_SETTINGS;
  assert.equal(G.heatBonus(0, s), 0);
  assert.equal(G.heatBonus(2, s), 10);
  assert.equal(G.heatBonus(7, s), 15);
});

test('faceoff jackpot goes to most correct, split on tie', () => {
  assert.deepEqual(G.faceoffJackpot({ t1: 3, t2: 1 }, teams, 40), { winners: ['t1'], each: 40 });
  assert.deepEqual(G.faceoffJackpot({ t1: 3, t2: 3 }, teams, 45), { winners: ['t1', 't2'], each: 25 });
  assert.deepEqual(G.faceoffJackpot({}, teams, 45), { winners: [], each: 0 });
});

test('wheel lands on the chosen wedge', () => {
  for (let i = 0; i < 200; i++) {
    const wedges = G.buildWheel(3);
    const wheel = { wedges, startedAt: 1000, stopAt: 1000 + Math.random() * 9000, resultIndex: Math.floor(Math.random() * 8), jitter: Math.random() * 2 - 1, baseAngle: Math.random() * 360 };
    const end = G.wheelAngle(wheel, wheel.stopAt + G.STOP_DURATION + 1);
    assert.equal(G.wedgeUnderPointer(end, 8), wheel.resultIndex);
    // keeps moving forward
    const mid = G.wheelAngle(wheel, wheel.stopAt + 100);
    assert.ok(mid > G.wheelAngle(wheel, wheel.stopAt));
  }
});

test('rounds get harder', () => {
  assert.deepEqual(G.levelsForRound(1, 4), ['Easy', 'Medium']);
  assert.deepEqual(G.levelsForRound(2, 4), ['Medium']);
  assert.deepEqual(G.levelsForRound(3, 4), ['Medium', 'Hard']);
  assert.deepEqual(G.levelsForRound(4, 4), ['Medium', 'Hard']);
  assert.deepEqual(G.levelsForRound(1, 1), ['Easy', 'Medium', 'Hard']);
});

test('rankByLevel prefers the round level, then the nearest', () => {
  const qs = [{ id: 'e', difficulty: 'Easy' }, { id: 'm', difficulty: 'Medium' }, { id: 'h', difficulty: 'Hard' }];
  assert.deepEqual(G.rankByLevel(qs, ['Medium', 'Hard']).map((q) => q.id), ['m', 'h']);
  assert.deepEqual(G.rankByLevel([qs[0]], ['Medium', 'Hard']).map((q) => q.id), ['e']);
  assert.deepEqual(G.rankByLevel([qs[0], qs[2]], ['Medium']).map((q) => q.id), ['e', 'h']);
  assert.deepEqual(G.rankByLevel([{ id: 'x' }, qs[2]], ['Easy', 'Medium']).map((q) => q.id), ['x']);
});

test('song questions: half points for the song, half for the artist', () => {
  const G = require('../public/js/game.js');
  const teams = [{ id: 'a', score: 0 }, { id: 'b', score: 0 }, { id: 'c', score: 0 }];
  const q = { value: 10, modifier: 'normal', results: { a: { song: true, artist: true }, b: { song: true, artist: false }, c: { song: false, artist: false } } };
  assert.deepEqual(G.scoreQuestion(q, teams, 20).deltas, { a: 10, b: 5, c: 0 });
  assert.deepEqual(G.scoreQuestion({ ...q, modifier: 'double' }, teams, 20).deltas, { a: 20, b: 10, c: 0 });
  assert.deepEqual(G.scoreQuestion({ ...q, modifier: 'wronglose' }, teams, 20).deltas, { a: 10, b: 0, c: -10 });
  const j = G.scoreQuestion({ ...q, modifier: 'jackpot' }, teams, 30);
  assert.equal(j.deltas.a, 30); assert.equal(j.deltas.b, 15); assert.equal(j.jackpotPaid, 30);
});
