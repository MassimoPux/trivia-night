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

test('draft wheel: base wedges with empty slots between, pool grows after round 1', () => {
  const w = G.draftWheel();
  assert.equal(w.length, G.BASE_WHEEL.length + G.DRAFT_SLOTS);
  assert.equal(w.filter((k) => k === 'empty').length, G.DRAFT_SLOTS);
  assert.ok(!G.draftPool(1).includes('wronglose'));
  assert.ok(G.draftPool(2).includes('wronglose') && G.draftPool(2).includes('triple'));
  for (const k of ['timebomb', 'lonewolf', 'underdog']) {
    assert.ok(!G.draftPool(2).includes(k) && G.draftPool(3).includes(k), k);
  }
  assert.ok(G.draftWeight('double', 1) > G.draftWeight('double', 4));
  assert.ok(G.draftWeight('triple', 4) > G.draftWeight('triple', 2));
  for (let r = 1; r <= 4; r++) assert.ok(G.draftWeight('fastest', r) >= 5);
  const count = (w, k) => w.filter((x) => x === k).length;
  const w1 = G.draftWheel(1), w4 = G.draftWheel(4);
  assert.equal(count(w1, 'normal'), 4); assert.equal(count(w1, 'jackpot'), 1);
  assert.equal(count(w4, 'normal'), 0); assert.equal(count(w4, 'double'), 3);
  assert.equal(count(w4, 'triple'), 1); assert.equal(count(w4, 'jackpot'), 1);
  assert.ok(count(G.draftWheel(2), 'normal') > count(G.draftWheel(3), 'normal'));
  for (let i = 0; i < 200; i++) assert.equal(new Set(G.dealOptions(3)).size, 3);
  const opts = G.dealOptions(1);
  assert.equal(new Set(opts).size, 3);
  for (const k of G.draftPool(2)) assert.ok(G.WEDGES[k], k);
});

test('new wedges score correctly', () => {
  const teams = [{ id: 'a', score: 0 }, { id: 'b', score: 0 }, { id: 'c', score: 0 }];
  const base = { value: 10, results: { a: true, b: true, c: false } };
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'rapid' }, teams, 20).deltas, { a: 20, b: 20, c: 0 });
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'doubledown', ownerId: 'b' }, teams, 20).deltas, { a: 10, b: 20, c: 0 });
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'lonewolf' }, teams, 20).deltas, { a: 10, b: 10, c: 0 });
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'lonewolf', results: { a: true } }, teams, 20).deltas, { a: 30, b: 0, c: 0 });
  for (const k of ['potboost', 'heatwave', 'blindpick', 'followup', 'timebomb']) {
    assert.deepEqual(G.scoreQuestion({ ...base, modifier: k }, teams, 20).deltas, { a: 10, b: 10, c: 0 }, k);
  }
  // mystery scores as whatever it turned into
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'mystery', mysteryAs: 'double' }, teams, 20).deltas, { a: 20, b: 20, c: 0 });
  // follow-up: only eligible teams can score
  assert.deepEqual(G.scoreQuestion({ ...base, modifier: 'normal', results: { a: true, c: true }, eligibleIds: ['a', 'b'] }, teams, 20).deltas, { a: 10, b: 0, c: 0 });
});

test('mystery only becomes effects that work after the answers, and only ones on the wheel', () => {
  const wheel = ['normal', 'fastest', 'rapid', 'mystery', 'triple', 'wronglose', 'timebomb', 'blindpick'];
  for (let i = 0; i < 50; i++) assert.equal(G.resolveMystery(wheel), 'triple');
  assert.equal(G.resolveMystery(['normal', 'mystery', 'fastest']), 'double');
});

test('places: tied teams share a place', () => {
  assert.deepEqual(G.places({ a: 100, b: 80, c: 80, d: 50 }), { a: 1, b: 2, c: 2, d: 4 });
});

test('awards from a game log', () => {
  const tm = [
    { id: 'a', name: 'A', score: 90 }, { id: 'b', name: 'B', score: 40 }, { id: 'c', name: 'C', score: 20 },
  ];
  const q = (deltas, credits, extra = {}) => ({ round: 1, category: 'Cat', deltas, credits, ...extra });
  const log = [
    q({ a: 0, b: 30, c: 10 }, { a: 0, b: 1, c: 1 }),
    q({ a: 10, b: 0, c: 10 }, { a: 1, b: 0, c: 1 }),
    q({ a: 50, b: 10, c: -10 }, { a: 1, b: 1, c: 0 }, { pot: { a: 40, b: 0, c: 0 } }),
    q({ a: 30, b: 0, c: 10 }, { a: 1, b: 0, c: 1 }),
  ];
  const faceoff = { correct: { a: 1, b: 3 }, nominees: { b: 'Sam' }, award: { winners: ['b'], each: 25 } };
  const awards = G.computeAwards(log, tm, faceoff, { questionsPerRound: 1 });
  const by = Object.fromEntries(awards.map((x) => [x.key, x]));
  assert.deepEqual(by.brains.teamIds, ['a', 'c']); // 3 correct each
  assert.deepEqual(by.streak.teamIds, ['a']); // a: 3 in a row
  assert.equal(by.haul.detail.startsWith('+50'), true);
  assert.deepEqual(by.jackpot.teamIds, ['a']); // 40 beats 25
  assert.deepEqual(by.ouch.teamIds, ['c']);
  assert.equal(by.faceoff.player, 'Sam');
  // a was 3rd after question 1 and finished 1st
  assert.deepEqual(by.comeback.teamIds, ['a']);
});

test('no awards for an empty game', () => {
  assert.deepEqual(G.computeAwards([], [{ id: 'a', name: 'A', score: 0 }], null), []);
});

test('players can be moved and swapped between teams by hand', () => {
  const teams = [{ id: 't1', players: ['A', 'B'] }, { id: 't2', players: ['C'] }, { id: 't3', players: [] }];
  assert.equal(G.movePlayer(teams, 't1', 0, 't3'), true);
  assert.deepEqual(teams.map((t) => t.players), [['B'], ['C'], ['A']]);
  assert.equal(G.swapPlayers(teams, 't2', 0, 't3', 0), true);
  assert.deepEqual(teams.map((t) => t.players), [['B'], ['A'], ['C']]);
  assert.equal(G.movePlayer(teams, 't1', 5, 't2'), false);
  assert.equal(G.movePlayer(teams, 't1', 0, 't1'), false);
  assert.equal(G.swapPlayers(teams, 't1', 0, 't1', 0), false);
  assert.deepEqual(teams.map((t) => t.players), [['B'], ['A'], ['C']]);
});

test('saved games move to the new face-off points once, keeping values the host chose', () => {
  assert.equal(G.DEFAULT_SETTINGS.faceoffPoints, 10);
  const old = { faceoffPoints: 20, rounds: 3 };
  assert.equal(G.upgradeSettings(old), true);
  assert.equal(old.faceoffPoints, 10);
  assert.equal(old.rounds, 3);
  old.faceoffPoints = 20; // set by hand afterwards
  assert.equal(G.upgradeSettings(old), false);
  assert.equal(old.faceoffPoints, 20);
  const custom = { faceoffPoints: 30, faceoffSeconds: 60 };
  G.upgradeSettings(custom);
  assert.equal(custom.faceoffPoints, 30);
  assert.equal(custom.faceoffQuestions, 15);
  assert.equal(custom.faceoffSeconds, undefined);
});
