// Game rules shared by the host page, the TV page and the tests.
// Everything here is plain functions on plain data.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Game = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const WEDGES = {
    normal:    { label: 'Normal',             short: 'NORMAL',     color: '#c98b4a', desc: 'Correct answers score the usual points.' },
    double:    { label: 'Double',             short: 'DOUBLE',     color: '#ff7a1a', desc: 'Correct answers score 2x!' },
    triple:    { label: 'Triple',             short: 'TRIPLE',     color: '#3cc4b8', desc: 'Correct answers score 3x!' },
    wronglose: { label: 'Wrong Answers Lose', short: 'WRONG = -',  color: '#e8432e', desc: 'Right answers score. Wrong or blank answers LOSE points!' },
    fastest:   { label: 'Fastest Finger',     short: 'FASTEST',    color: '#fff1d6', desc: 'Only the first correct board scores, and it scores 2x!' },
    underdog:  { label: 'Underdog',           short: 'UNDERDOG',   color: '#8fd14f', desc: 'Last place scores 3x if correct!' },
    jackpot:   { label: 'Jackpot',            short: 'JACKPOT',    color: '#ffc93c', desc: 'Usual points PLUS correct teams split the Jackpot!' },
  };

  // Wedge counts per round (8 wedges each). Rounds past the table reuse the last column.
  const WHEEL_BY_ROUND = [
    { normal: 4, double: 2, triple: 0, wronglose: 0, fastest: 1, underdog: 0, jackpot: 1 },
    { normal: 3, double: 2, triple: 0, wronglose: 0, fastest: 1, underdog: 1, jackpot: 1 },
    { normal: 2, double: 2, triple: 1, wronglose: 1, fastest: 1, underdog: 0, jackpot: 1 },
    { normal: 1, double: 2, triple: 1, wronglose: 2, fastest: 0, underdog: 1, jackpot: 1 },
  ];

  const DEFAULT_SETTINGS = {
    rounds: 4,
    questionsPerRound: 5,
    answerSeconds: 45,
    faceoffSeconds: 90,
    faceoffPoints: 20,
    baseValue: 10,
    heatStep: 5,
    heatMaxLevel: 3,
    jackpotStart: 20,
    jackpotGrowth: 5,
  };

  const TEAM_COLORS = ['#ff7a1a', '#3cc4b8', '#ffc93c', '#f48fb1', '#8fd14f', '#e8432e', '#fff1d6', '#c39bdc'];
  const TEAM_NAMES = [
    'The Quizzly Bears', 'Quiz Khalifa', 'The Brainiacs', 'Les Quizerables', 'The Know-It-Owls',
    'Trivia Newton John', 'The Smarty Pints', 'Spin Doctors', 'The Wheel Deal', 'Agatha Quiztie',
    'The Answer Ninjas', 'Quizteama Aguilera', 'The Fact Pack', 'Hot Takes', 'The Guessing Gang',
  ];

  function shuffle(arr, rand = Math.random) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Build a wheel for a round, spreading the same wedge types apart.
  function buildWheel(round, rand = Math.random) {
    const counts = WHEEL_BY_ROUND[Math.min(round, WHEEL_BY_ROUND.length) - 1];
    let best = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      const list = [];
      for (const [k, n] of Object.entries(counts)) for (let i = 0; i < n; i++) list.push(k);
      const s = shuffle(list, rand);
      let clashes = 0;
      for (let i = 0; i < s.length; i++) if (s[i] === s[(i + 1) % s.length]) clashes++;
      if (!best || clashes < best.clashes) best = { s, clashes };
      if (clashes === 0) break;
    }
    return best.s;
  }

  function randomTeams(players, teamCount, rand = Math.random) {
    const names = shuffle(TEAM_NAMES, rand);
    const teams = [];
    for (let i = 0; i < teamCount; i++) {
      teams.push({ id: 't' + (i + 1), name: names[i % names.length], color: TEAM_COLORS[i % TEAM_COLORS.length], players: [], score: 0 });
    }
    shuffle(players, rand).forEach((p, i) => teams[i % teamCount].players.push(p));
    return teams;
  }

  // Which difficulty levels a round prefers: early rounds easier, later rounds harder.
  // With 4 rounds: 1 = Easy+Medium, 2 = Medium, 3 and 4 = Medium+Hard.
  function levelsForRound(round, rounds) {
    if (!rounds || rounds <= 1) return ['Easy', 'Medium', 'Hard'];
    const f = (round - 1) / (rounds - 1);
    if (f < 0.2) return ['Easy', 'Medium'];
    if (f < 0.5) return ['Medium'];
    return ['Medium', 'Hard'];
  }

  // Order a list of questions by how well they suit the round: preferred level first,
  // then the nearest other level. Questions without a level count as Medium.
  function rankByLevel(list, levels) {
    const val = { Easy: 0, Medium: 1, Hard: 2 };
    const want = levels.map((l) => val[l]);
    const dist = (q) => Math.min(...want.map((w) => Math.abs(w - (val[q.difficulty] ?? 1))));
    const best = Math.min(...list.map(dist));
    return list.filter((q) => dist(q) === best);
  }

  function heatBonus(level, settings) {
    return Math.min(level || 0, settings.heatMaxLevel) * settings.heatStep;
  }

  function roundUpTo5(n) {
    return Math.ceil(n / 5) * 5;
  }

  // Lowest-scoring team ids (all tied last-place teams).
  function lastPlaceIds(teams) {
    if (!teams.length) return [];
    const min = Math.min(...teams.map((t) => t.score));
    return teams.filter((t) => t.score === min).map((t) => t.id);
  }

  // Work out each team's points for a finished question.
  // q: { modifier, value, results: {teamId: true|false}, firstTeamId, underdogIds }
  // Returns { deltas: {teamId: n}, jackpotPaid: n, jackpotEach: n }
  // How much of a question a team got: true = all of it; for songs
  // {song, artist} gives half for each part.
  function credit(r) {
    if (r === true) return 1;
    if (r && typeof r === 'object') return (r.song ? 0.5 : 0) + (r.artist ? 0.5 : 0);
    return 0;
  }

  function scoreQuestion(q, teams, jackpot) {
    const v = q.value;
    const deltas = {};
    const cr = (t) => credit(q.results[t.id]);
    const totalCredit = teams.reduce((n, t) => n + cr(t), 0);
    let jackpotPaid = 0, jackpotEach = 0;
    for (const t of teams) {
      const c = cr(t);
      const pts = (mult) => Math.round(mult * v * c);
      let d = 0;
      switch (q.modifier) {
        case 'double': d = pts(2); break;
        case 'triple': d = pts(3); break;
        // each part wrong loses its share; all wrong loses the full value
        case 'wronglose': d = Math.round(v * c - v * (1 - c)); break;
        case 'fastest': d = c > 0 && t.id === q.firstTeamId ? pts(2) : 0; break;
        case 'underdog': d = pts((q.underdogIds || []).includes(t.id) ? 3 : 1); break;
        case 'jackpot': {
          // usual points, plus the pot shared by how much each team got right
          if (c > 0) {
            const share = roundUpTo5(jackpot * c / totalCredit);
            d = pts(1) + share;
            jackpotEach = Math.max(jackpotEach, share);
          }
          break;
        }
        default: d = pts(1);
      }
      deltas[t.id] = d;
    }
    if (q.modifier === 'jackpot' && totalCredit > 0) jackpotPaid = jackpot;
    return { deltas, jackpotPaid, jackpotEach };
  }

  // Leftover jackpot after the face-off: teams with the most correct answers split it.
  function faceoffJackpot(correctCounts, teams, jackpot) {
    const counts = teams.map((t) => correctCounts[t.id] || 0);
    const max = Math.max(0, ...counts);
    if (max === 0 || jackpot <= 0) return { winners: [], each: 0 };
    const winners = teams.filter((t) => (correctCounts[t.id] || 0) === max).map((t) => t.id);
    return { winners, each: roundUpTo5(jackpot / winners.length) };
  }

  function standings(teams) {
    return teams.slice().sort((a, b) => b.score - a.score);
  }

  // ---- Wheel motion (shared by TV animation and host timing) ----
  const SPIN_SPEED = 0.6;     // degrees per millisecond while free-spinning
  const STOP_DURATION = 6000; // ms from "stop" to landing

  // Angle (degrees, clockwise) of the wheel at a server time.
  // wheel: { startedAt, stopAt?, resultIndex?, jitter?, wedges }
  function wheelAngle(wheel, now) {
    if (!wheel || !wheel.startedAt) return wheel && wheel.restAngle || 0;
    const base = wheel.baseAngle || 0;
    if (!wheel.stopAt || now < wheel.stopAt) return base + SPIN_SPEED * (now - wheel.startedAt);
    const a0 = base + SPIN_SPEED * (wheel.stopAt - wheel.startedAt);
    const af = wheelFinalAngle(wheel);
    const x = Math.min(1, (now - wheel.stopAt) / STOP_DURATION);
    const ease = 1 - Math.pow(1 - x, 3);
    return a0 + (af - a0) * ease;
  }

  function wheelFinalAngle(wheel) {
    const base = wheel.baseAngle || 0;
    const a0 = base + SPIN_SPEED * (wheel.stopAt - wheel.startedAt);
    const n = wheel.wedges.length;
    const w = 360 / n;
    const target = wheel.resultIndex * w + w / 2 + (wheel.jitter || 0) * w * 0.35;
    // pointer at top reads wheel coordinate (-angle mod 360)
    const desiredMod = ((-target % 360) + 360) % 360;
    const minTravel = (SPIN_SPEED * STOP_DURATION) / 3 - 180;
    let af = a0 + minTravel;
    const cur = ((af % 360) + 360) % 360;
    af += ((desiredMod - cur) + 360) % 360;
    return af;
  }

  function wedgeUnderPointer(angle, n) {
    const w = 360 / n;
    const coord = ((-angle % 360) + 360) % 360;
    return Math.floor(coord / w) % n;
  }

  function wheelLanded(wheel, now) {
    return !!(wheel && wheel.stopAt && now >= wheel.stopAt + STOP_DURATION);
  }

  return {
    WEDGES, WHEEL_BY_ROUND, DEFAULT_SETTINGS, TEAM_COLORS, TEAM_NAMES,
    shuffle, buildWheel, randomTeams, levelsForRound, rankByLevel, heatBonus, roundUpTo5, lastPlaceIds,
    credit, scoreQuestion, faceoffJackpot, standings,
    SPIN_SPEED, STOP_DURATION, wheelAngle, wheelFinalAngle, wedgeUnderPointer, wheelLanded,
  };
});
