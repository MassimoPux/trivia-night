// Host remote: runs the game. Every change builds a new state, saves it on
// this phone, and sends it to the server, which passes it to the TV.
(function () {
  const G = window.Game;
  const $ = (sel) => document.querySelector(sel);
  const app = $('#app');

  const LS_STATE = 'swt_state';
  const LS_HISTORY = 'swt_history';
  const LS_USED = 'swt_used';
  const LS_PIN = 'swt_pin';
  const LS_PLAYERS = 'swt_players';
  const LS_REALHIST = 'swt_realhist'; // undo steps of the real game while testing the face-off
  const LS_OFFCATS = 'swt_offcats'; // categories the host switched off (kept between games)

  let state = load(LS_STATE) || freshState();
  G.upgradeSettings(state.settings);
  let history = load(LS_HISTORY) || [];
  let used = new Set(load(LS_USED) || []);
  let offCats = new Set(load(LS_OFFCATS) || []);
  let catsOpen = false;
  let questions = [];
  let tvCount = 0;
  let connStatus = 'connecting';
  let menuOpen = false;
  let scoresOpen = false;
  let draftPlayers = localStorage.getItem(LS_PLAYERS) || '';
  let draftTeamCount = 4;
  let picked = null; // player being edited on the teams screen: { teamId, idx, name, swap }
  let addingTo = null; // team whose "add player" box is open
  let buzz = { key: null, list: [], players: {} }; // buzzers, from the server
  let handScoring = null; // the face-off's score-by-hand buttons: shown, hidden, or null = only when no phones joined
  let joinCode = false; // QR code shown on this phone

  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function save(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  function freshState() {
    return {
      gameId: Math.random().toString(36).slice(2, 10),
      version: 1,
      at: 0, // server time of the last change; the newest game wins when a phone reconnects
      phase: 'lobby',
      settings: { ...G.DEFAULT_SETTINGS },
      teams: [],
      order: [],
      turnIndex: 0,
      round: 1,
      qInRound: 0,
      heat: {},
      jackpot: G.DEFAULT_SETTINGS.jackpotStart,
      wheel: { wedges: G.draftWheel(), owners: [], startedAt: null, restAngle: 0 },
      draft: null,
      offered: [],
      asked: [], // questions already shown this game, never repeated
      current: null,
      faceoff: null,
      overlay: null,
      final: null,
      paused: null, // { at, timerWasRunning } while the TV shows the break screen
      log: [], // one entry per scored question, for the end-of-night awards
      roundStart: null, // scores at the start of the round, for the scoreboard arrows
      rulesSlide: 0,
      awards: null,
    };
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const now = () => net.now();
  const dark = (hex) => { const n = parseInt(hex.slice(1), 16); return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 150; };
  const teamById = (s, id) => s.teams.find((t) => t.id === id);
  const splitNames = (text) => text.split(/[\n,]+/).map((p) => p.trim()).filter(Boolean);
  // the player being edited, or null if the teams changed underneath (undo, re-shuffle, second remote)
  const pickedPlayer = () => {
    const t = picked && state.phase === 'teams' && teamById(state, picked.teamId);
    return t && t.players[picked.idx] === picked.name ? picked : null;
  };
  const chooser = (s) => teamById(s, s.order[s.turnIndex % Math.max(1, s.order.length)]);

  // ---- committing state ----
  function commit(next, { undoable = true, rerender = true } = {}) {
    if (undoable) {
      history.push(state);
      if (history.length > 40) history.shift();
      save(LS_HISTORY, history);
    }
    next.version = (state.version || 0) + 1;
    next.at = now();
    // scores shown on top of the TV get out of the way when the game moves on
    if (next.phase !== state.phase) next.overlay = null;
    state = next;
    save(LS_STATE, state);
    net.send({ type: 'state', state });
    if (rerender) render();
  }

  function act(fn, opts) {
    const next = clone(state);
    const r = fn(next);
    if (r === false) return;
    commit(next, opts);
  }

  function undo() {
    if (!history.length) return;
    const prev = history.pop();
    save(LS_HISTORY, history);
    G.upgradeSettings(prev.settings);
    keepLive(prev, state);
    prev.version = (state.version || 0) + 1;
    prev.at = now();
    state = prev;
    save(LS_STATE, state);
    net.send({ type: 'state', state });
    toast('Undone');
    render();
  }

  // Undo must not rewind things that kept going since the saved step: the clock,
  // breaks, answer marks and the spinning wheel.
  function keepLive(prev, cur) {
    prev.overlay = prev.phase === cur.phase ? cur.overlay : null;
    const sameQuestion = prev.phase === 'question' && cur.phase === 'question' && prev.current.question.key === cur.current.question.key;
    if (sameQuestion) {
      prev.current = cur.current;
      prev.timer = cur.timer;
      prev.paused = cur.paused;
    } else if (prev.phase === 'faceoff' && cur.phase === 'faceoff') {
      prev.paused = cur.paused;
    } else if (prev.phase === cur.phase && prev.phase !== 'question') {
      if (prev.phase === 'spinning') { prev.wheel = cur.wheel; prev.current = cur.current; }
      prev.paused = cur.paused;
    } else if (prev.paused) {
      resume(prev);
    }
  }

  // end a break: frozen clocks and a half-played song carry on where they stopped
  function resume(s) {
    const t = s.phase === 'question' ? s.timer : null;
    const f = s.phase === 'faceoff' ? s.faceoff : null;
    const clip = s.phase === 'question' && s.current.clip;
    if (t && s.paused.timerWasRunning && t.pausedRemaining != null) { t.endsAt = now() + t.pausedRemaining; t.pausedRemaining = null; }
    if (f) f.answerFrom = now(); // whoever was answering gets their full time again
    if (clip && clip.startedAt + s.current.question.duration * 1000 > s.paused.at) clip.startedAt += now() - s.paused.at;
    s.paused = null;
  }

  // start a break
  function freeze(s) {
    const t = s.phase === 'question' ? s.timer : null;
    s.paused = { at: now(), timerWasRunning: false };
    if (t && !t.waitingClip && t.pausedRemaining == null && t.endsAt > now()) { t.pausedRemaining = t.endsAt - now(); s.paused.timerWasRunning = true; }
  }

  function fx(name) { net.send({ type: 'fx', fx: name }); }

  // ---- questions ----
  const allMainQs = () => questions.filter((q) => q.type === 'main');
  const mainQs = () => allMainQs().filter((q) => !offCats.has(q.category));
  function allCategories() {
    return [...new Set(allMainQs().map((q) => q.category))];
  }
  function categories() {
    return allCategories().filter((c) => !offCats.has(c));
  }
  function toggleCat(c) {
    if (offCats.has(c)) offCats.delete(c);
    else if (categories().length <= 3) return toast('Keep at least 3 categories on');
    else offCats.add(c);
    save(LS_OFFCATS, [...offCats]);
    render();
  }
  function allCats(on) {
    offCats = on ? new Set() : new Set(allCategories().slice(3));
    save(LS_OFFCATS, [...offCats]);
    render();
  }
  function categoryPicker() {
    const all = allCategories();
    if (!all.length) return '';
    const count = (c) => allMainQs().filter((q) => q.category === c).length;
    return `
      <div class="catpick">
        <button class="ghost" data-a="catsOpen">🗂️ Categories: <b>${categories().length} of ${all.length} on</b> ${catsOpen ? '▲' : '▼'}</button>
        ${catsOpen ? `
        <p class="muted">Tap a category to switch it on or off for this game.</p>
        <div class="catgrid">${all.map((c) => `<button class="cattog ${offCats.has(c) ? 'off' : 'on'}" data-a="toggleCat" data-cat="${esc(c)}">${offCats.has(c) ? '✗' : '✓'} ${esc(c)} <small>${count(c)}</small></button>`).join('')}</div>
        <div class="row"><button data-a="allCats" data-on="1">All on</button></div>` : ''}
      </div>`;
  }
  function roundLevels() {
    return G.levelsForRound(state.round, state.settings.rounds);
  }
  // same wording counts as the same question, even across lists (e.g. main and face-off)
  // movie screenshots count by movie, so two shots of the same film never come up in one game
  const askKey = (q) => (q.audio ? 'a:' + q.audio : q.image ? 'm:' + (q.group || q.answer) : 't:' + String(q.question).trim().toLowerCase());
  const notAsked = (asked) => { const set = new Set(asked || []); return (q) => !set.has(askKey(q)); };
  function availableIn(cat) {
    return mainQs().filter((q) => q.category === cat).filter(notAsked(state.asked));
  }
  function unusedIn(cat) {
    return availableIn(cat).filter((q) => !used.has(q.id));
  }
  // categories that still have an unused question at this round's level
  function freshAtLevel(cat) {
    const lv = roundLevels();
    return unusedIn(cat).filter((q) => lv.includes(q.difficulty || 'Medium')).length;
  }
  function pickQuestion(type, cat, exceptId, asked) {
    const pool = questions.filter((q) => q.type === type && (!cat || q.category === cat) && q.id !== exceptId && !(type === 'main' && offCats.has(q.category)))
      .filter(notAsked(asked || state.asked));
    const fresh = pool.filter((q) => !used.has(q.id));
    let list = fresh.length ? fresh : pool;
    if (!list.length) return null;
    if (type === 'main') list = G.rankByLevel(list, roundLevels());
    const q = list[Math.floor(Math.random() * list.length)];
    const out = { id: q.id, question: q.question, answer: q.answer, category: q.category, difficulty: q.difficulty || '', reused: !fresh.length, key: askKey(q) };
    if (q.audio) Object.assign(out, { audio: q.audio, duration: q.duration, artist: q.artist || '' });
    if (q.image) Object.assign(out, { image: q.image, group: q.group || '' });
    return out;
  }
  // warm-up question: an easy one, never a song clip or movie screenshot
  function pickPractice() {
    const pool = mainQs().filter((q) => !q.audio && !q.image).filter(notAsked(state.asked));
    const fresh = pool.filter((q) => !used.has(q.id));
    let list = fresh.length ? fresh : pool;
    if (!list.length) return null;
    list = G.rankByLevel(list, ['Easy']);
    const q = list[Math.floor(Math.random() * list.length)];
    return { id: q.id, question: q.question, answer: q.answer, category: q.category, difficulty: q.difficulty || '', reused: !fresh.length, key: askKey(q) };
  }
  // a song clip's timer waits until the host first plays the clip
  function newTimer(s, q) {
    const mod = s.current && s.current.modifier;
    const bomb = mod === 'timebomb';
    // time bomb: a secret fuse, somewhere between 15 and 45 seconds
    const total = (bomb ? 15 + Math.floor(Math.random() * 31) : mod === 'rapid' ? 15 : s.settings.answerSeconds) * 1000;
    if (q && q.audio) return { endsAt: null, pausedRemaining: total, total, bomb, waitingClip: true };
    return { endsAt: now() + total, pausedRemaining: null, total, bomb };
  }
  // every hot category gets one more flame
  function heatWave(s) {
    for (const c of Object.keys(s.heat)) if (s.heat[c] > 0) s.heat[c] = Math.min(s.heat[c] + 1, s.settings.heatMaxLevel);
  }
  function markUsed(id) {
    if (!id || state.test) return; // testing doesn't use up questions
    used.add(id);
    save(LS_USED, [...used]);
  }

  // Buzzers open a moment after a new question appears, so a late press for the last
  // question doesn't count for this one.
  const BUZZ_DELAY = 600;

  // ---- game actions ----
  const A = {
    makeTeams() {
      const players = splitNames(draftPlayers);
      localStorage.setItem(LS_PLAYERS, draftPlayers);
      if (players.length < draftTeamCount) return toast(`Add at least ${draftTeamCount} players`);
      act((s) => {
        s.teams = G.randomTeams(players, draftTeamCount);
        s.phase = 'teams';
      });
      fx('whoosh');
    },
    reshuffle() {
      act((s) => {
        const players = s.teams.flatMap((t) => t.players);
        const fresh = G.randomTeams(players, s.teams.length);
        s.teams.forEach((t, i) => { t.players = fresh[i].players; });
      });
      fx('whoosh');
    },
    newNames() {
      act((s) => {
        const names = G.shuffle(G.TEAM_NAMES.filter((n) => !s.teams.some((t) => t.name === n)));
        s.teams.forEach((t, i) => { t.name = names[i % names.length]; });
      });
    },
    rename(id, name) {
      act((s) => { const t = teamById(s, id); if (!t || !name.trim()) return false; t.name = name.trim(); }, { rerender: false });
    },
    // tap a player to edit them; in swap mode, tap the player they trade places with
    pickPlayer(teamId, idx) {
      const p = pickedPlayer();
      addingTo = null;
      if (p && p.swap && p.teamId !== teamId) {
        picked = null;
        act((s) => G.swapPlayers(s.teams, p.teamId, p.idx, teamId, idx));
        return;
      }
      const same = p && p.teamId === teamId && p.idx === idx;
      picked = same ? null : { teamId, idx, name: teamById(state, teamId).players[idx], swap: false };
      render();
    },
    movePlayer(toId) {
      const p = pickedPlayer();
      picked = null;
      if (!p) return render();
      act((s) => G.movePlayer(s.teams, p.teamId, p.idx, toId));
    },
    renamePlayer(name) {
      const p = pickedPlayer();
      if (!p || !name.trim() || name.trim() === p.name) return false;
      picked = { ...p, name: name.trim() };
      act((s) => { teamById(s, p.teamId).players[p.idx] = name.trim(); }, { rerender: false });
      return true;
    },
    removePlayer() {
      const p = pickedPlayer();
      picked = null;
      if (!p) return render();
      act((s) => { teamById(s, p.teamId).players.splice(p.idx, 1); });
      toast(`${p.name} removed`);
    },
    addPlayers(teamId, text) {
      const names = splitNames(text);
      if (!names.length) return toast('Type a name first');
      act((s) => { teamById(s, teamId).players.push(...names); });
      const box = document.getElementById('addname');
      if (box) box.focus(); // ready for the next name
    },
    backToLobby() {
      // keep the player list in step with edits made on the teams screen
      draftPlayers = state.teams.flatMap((t) => t.players).join('\n');
      localStorage.setItem(LS_PLAYERS, draftPlayers);
      act((s) => { s.phase = 'lobby'; });
    },
    lockTeams() {
      if (!mainQs().length) return toast('No questions loaded yet');
      act((s) => {
        s.order = G.shuffle(s.teams.map((t) => t.id));
        s.turnIndex = 0; s.round = 1; s.qInRound = 0; s.heat = {};
        s.teams.forEach((t) => { t.score = 0; });
        s.jackpot = s.settings.jackpotStart;
        s.wheel = { wedges: G.draftWheel(), owners: [], startedAt: null, restAngle: 0 };
        s.draft = null;
        s.log = [];
        s.roundStart = G.scoreMap(s.teams);
        s.rulesSlide = 0;
        s.phase = 'rules';
      });
    },
    rulesGo(d) {
      act((s) => { s.rulesSlide = Math.max(0, Math.min(G.RULES.length - 1, (s.rulesSlide || 0) + d)); }, { undoable: false });
      fx('whoosh');
    },
    startPractice() {
      const q = pickPractice();
      if (!q) return toast('No questions available');
      act((s) => {
        s.asked = (s.asked || []).concat(q.key);
        s.current = {
          modifier: 'normal', practice: true, chooserId: null, category: q.category, heatLevel: 0, value: 0,
          question: q, results: {}, firstTeamId: null, underdogIds: [], clip: null,
        };
        s.timer = newTimer(s, q);
        s.phase = 'question';
      });
    },
    toRound1() {
      act((s) => { s.current = null; s.timer = null; s.phase = 'round_intro'; });
    },
    startDraft() {
      act((s) => {
        // a wheel made by an older version has no empty slots: rebuild it
        if (!s.wheel.wedges.includes('empty')) s.wheel = { wedges: G.draftWheel(s.round), owners: [], startedAt: null, restAngle: s.wheel.restAngle || 0 };
        s.draft = { pick: 0, picks: [], options: G.dealOptions(s.round) };
        s.phase = 'draft';
      });
    },
    draftPicker(s) {
      const n = s.order.length || 1;
      return s.order[(s.round - 1 + s.draft.pick) % n];
    },
    draftPick(k) {
      act((s) => {
        const d = s.draft;
        const idx = s.wheel.wedges.indexOf('empty');
        if (idx < 0 || !d) return;
        const teamId = A.draftPicker(s);
        s.wheel.wedges[idx] = k;
        s.wheel.owners = s.wheel.owners || [];
        s.wheel.owners[idx] = teamId;
        d.picks.push({ k, teamId });
        d.pick += 1;
        d.options = s.wheel.wedges.includes('empty') ? G.dealOptions(s.round) : [];
      });
      fx('reveal');
    },
    redeal() {
      act((s) => { s.draft.options = G.dealOptions(s.round); }, { undoable: false });
    },
    toTurn() {
      act((s) => {
        // any slot not drafted becomes a Normal wedge
        s.wheel.wedges = s.wheel.wedges.map((k) => (k === 'empty' ? 'normal' : k));
        s.phase = 'turn';
        s.current = null;
        s.offered = [];
        s.wheel = { wedges: s.wheel.wedges, owners: s.wheel.owners || [], startedAt: null, restAngle: s.wheel.restAngle || 0 };
      });
    },
    spin() {
      act((s) => {
        s.wheel = { wedges: s.wheel.wedges, owners: s.wheel.owners || [], startedAt: now(), stopAt: null, baseAngle: s.wheel.restAngle || 0, restAngle: s.wheel.restAngle || 0, spinId: Math.random() };
        s.phase = 'spinning';
      }, { undoable: false });
    },
    stop() {
      act((s) => {
        const w = s.wheel;
        w.stopAt = now();
        w.resultIndex = Math.floor(Math.random() * w.wedges.length);
        w.jitter = Math.random() * 2 - 1;
        w.restAngle = G.wheelFinalAngle(w) % 360;
        s.current = { modifier: w.wedges[w.resultIndex], chooserId: chooser(s).id, ownerId: (w.owners || [])[w.resultIndex] || null };
        // settled now, so undoing and re-scoring can't change what the Mystery was
        if (s.current.modifier === 'mystery') s.current.mysteryPick = G.resolveMystery(w.wedges);
      }, { undoable: false });
    },
    showCategories() {
      act((s) => {
        if (s.current.modifier !== 'jackpot') s.jackpot += s.settings.jackpotGrowth;
        if (s.current.modifier === 'potboost') s.jackpot += 20;
        if (s.current.modifier === 'heatwave') heatWave(s);
        // only categories with a question not yet asked this game
        const cats = categories().filter((c) => availableIn(c).length);
        const atLevel = cats.filter((c) => freshAtLevel(c));
        const withFresh = cats.filter((c) => unusedIn(c).length);
        const pool = atLevel.length >= 3 ? atLevel : withFresh.length >= 3 ? withFresh : cats;
        s.offered = G.shuffle(pool).slice(0, 3);
        s.phase = 'categories';
      });
      fx('whoosh');
    },
    chooseCategory(cat) {
      const q = pickQuestion('main', cat);
      if (!q) return toast('No questions left in that category');
      act((s) => {
        s.asked = (s.asked || []).concat(q.key);
        const level = Math.min(s.heat[cat] || 0, s.settings.heatMaxLevel);
        for (const c of s.offered) if (c !== cat) s.heat[c] = Math.min((s.heat[c] || 0) + 1, s.settings.heatMaxLevel);
        s.heat[cat] = 0;
        Object.assign(s.current, {
          category: cat,
          heatLevel: level,
          value: s.settings.baseValue + G.heatBonus(level, s.settings),
          question: q,
          results: {},
          firstTeamId: null,
          underdogIds: G.lastPlaceIds(s.teams),
          jackpotAtStart: s.jackpot,
          clip: null,
        });
        s.timer = newTimer(s, q);
        s.phase = 'question';
      });
    },
    swapQuestion() {
      const q = state.current.practice ? pickPractice() : pickQuestion('main', state.current.category, state.current.question.id);
      if (!q) return toast('No other questions left in this category');
      markUsed(state.current.question.id);
      act((s) => {
        s.asked = (s.asked || []).concat(q.key);
        s.current.question = q;
        s.current.clip = null;
        s.current.results = {}; // marks belonged to the old question
        s.current.firstTeamId = null;
        s.timer = newTimer(s, q);
      });
    },
    playClip() {
      const q = state.current && state.current.question;
      if (!q || !q.audio) return;
      act((s) => {
        const t = now();
        const prevId = (s.current.clip && s.current.clip.playId) || 0;
        s.current.clip = { playId: prevId + 1, startedAt: t + 400 };
        // first play: the answer timer starts when the clip ends; replays leave it alone
        if (s.timer && s.timer.waitingClip) {
          s.timer = { endsAt: t + 400 + q.duration * 1000 + s.timer.total, pausedRemaining: null, total: s.timer.total, bomb: s.timer.bomb };
        }
      }, { undoable: false });
    },
    // Pause the whole game: the TV shows the break screen until the host resumes.
    // A running answer timer is frozen meanwhile.
    togglePause() {
      act((s) => {
        if (s.paused) {
          resume(s);
        } else {
          freeze(s);
        }
      }, { undoable: false });
    },
    addTime() {
      act((s) => {
        const t = s.timer;
        if (t.pausedRemaining != null) t.pausedRemaining += 15000;
        else t.endsAt = Math.max(t.endsAt, now()) + 15000;
        t.total += 15000;
        t.early = false;
      }, { undoable: false });
    },
    endTimer() {
      act((s) => {
        const t = s.timer;
        // ended before time ran out: everyone finished, so the TV plays a happy sound
        const left = t.waitingClip ? t.total : t.pausedRemaining != null ? t.pausedRemaining : t.endsAt - now();
        t.early = left > 1000;
        t.endsAt = now(); t.pausedRemaining = null; t.waitingClip = false;
      }, { undoable: false });
    },
    mark(teamId, val) {
      act((s) => {
        s.current.results[teamId] = val;
        if (!val && s.current.firstTeamId === teamId) s.current.firstTeamId = null;
      }, { undoable: false });
    },
    markPart(teamId, part) {
      act((s) => {
        const prev = s.current.results[teamId];
        const r = prev && typeof prev === 'object' ? { ...prev } : { song: prev === true, artist: prev === true };
        r[part] = !r[part];
        s.current.results[teamId] = r;
        if (!G.credit(r) && s.current.firstTeamId === teamId) s.current.firstTeamId = null;
      }, { undoable: false });
    },
    setFirst(teamId) {
      act((s) => {
        s.current.firstTeamId = s.current.firstTeamId === teamId ? null : teamId;
        if (s.current.firstTeamId && !G.credit(s.current.results[teamId])) s.current.results[teamId] = true;
      }, { undoable: false });
    },
    reveal() {
      const c = state.current;
      if (c.modifier === 'fastest' && Object.values(c.results).some((r) => G.credit(r) > 0) && !c.firstTeamId) {
        return toast('Tap which team was FIRST');
      }
      markUsed(c.question.id);
      if (c.practice) {
        return act((s) => {
          s.current.deltas = Object.fromEntries(s.teams.map((t) => [t.id, 0]));
          s.timer = null;
          s.phase = 'reveal';
          s.revealedAt = now();
        });
      }
      act((s) => {
        const c = s.current;
        if (c.modifier === 'mystery') {
          c.mysteryAs = c.mysteryPick || G.resolveMystery(s.wheel.wedges);
          if (c.mysteryAs === 'doubledown') {
            const i = s.wheel.wedges.indexOf('doubledown');
            c.ownerId = (s.wheel.owners || [])[i] || null;
          }
        }
        const eff = c.mysteryAs || c.modifier;
        const r = G.scoreQuestion(s.current, s.teams, s.jackpot);
        s.current.deltas = r.deltas;
        s.current.jackpotPaid = r.jackpotPaid;
        s.current.jackpotEach = r.jackpotEach;
        s.teams.forEach((t) => { t.score += r.deltas[t.id] || 0; });
        const credits = Object.fromEntries(s.teams.map((t) => [t.id, c.eligibleIds && !c.eligibleIds.includes(t.id) ? 0 : G.credit(c.results[t.id])]));
        const entry = { round: s.round, category: c.category, deltas: r.deltas, credits };
        if (c.eligibleIds) entry.eligible = c.eligibleIds;
        if (r.jackpotPaid) {
          // each team's share of the pot = what it got beyond the usual points
          entry.pot = Object.fromEntries(s.teams.map((t) => [t.id, Math.max(0, (r.deltas[t.id] || 0) - Math.round(c.value * credits[t.id]))]));
        }
        s.log = (s.log || []).concat(entry);
        if (r.jackpotPaid) s.jackpot = s.settings.jackpotStart;
        if (c.modifier === 'mystery' && eff === 'potboost') s.jackpot += 20;
        if (c.modifier === 'mystery' && eff === 'heatwave') heatWave(s);
        c.followupFor = null;
        if (eff === 'followup' && !c.isFollowup) {
          const ids = s.teams.filter((t) => G.credit(c.results[t.id]) > 0).map((t) => t.id);
          if (ids.length) c.followupFor = ids;
        }
        s.timer = null;
        s.phase = 'reveal';
        s.revealedAt = now();
      });
    },
    startFollowup() {
      const c = state.current;
      const q = pickQuestion('main', c.category) || pickQuestion('main');
      if (!q) return toast('No questions left');
      act((s) => {
        s.asked = (s.asked || []).concat(q.key);
        s.current = {
          modifier: 'normal', chooserId: c.chooserId, category: q.category, heatLevel: 0,
          value: 10, question: q, results: {}, firstTeamId: null, underdogIds: [],
          eligibleIds: c.followupFor, isFollowup: true, clip: null,
        };
        s.timer = newTimer(s, q);
        s.phase = 'question';
      });
    },
    nextQuestion() {
      if (state.current && state.current.practice) return A.toRound1();
      act((s) => {
        s.qInRound += 1;
        s.turnIndex = (s.turnIndex + 1) % s.order.length;
        if (s.qInRound >= s.settings.questionsPerRound) {
          s.phase = 'scoreboard';
        } else {
          s.phase = 'turn';
          s.current = null;
          s.wheel = { wedges: s.wheel.wedges, owners: s.wheel.owners || [], startedAt: null, restAngle: s.wheel.restAngle || 0 };
        }
      });
    },
    afterScoreboard() {
      act((s) => {
        s.roundStart = G.scoreMap(s.teams);
        if (s.round < s.settings.rounds) {
          s.round += 1; s.qInRound = 0;
          s.wheel = { wedges: G.draftWheel(s.round), owners: [], startedAt: null, restAngle: 0 };
          s.draft = null;
          s.phase = 'round_intro';
        } else {
          s.faceoff = { nominees: {}, correct: {}, locked: [], q: null };
          s.phase = 'faceoff_intro';
        }
      });
    },
    setNominee(teamId, name) {
      act((s) => { s.faceoff.nominees[teamId] = name.trim(); }, { undoable: false, rerender: false });
    },
    // names typed on the players' phones; a name the host changes afterwards stays
    takeNames() {
      if (!state.faceoff || !['faceoff_intro', 'faceoff'].includes(state.phase)) return;
      const joined = state.faceoff.joined || {};
      const fresh = Object.keys(buzz.players).filter((id) => teamById(state, id) && joined[id] !== buzz.players[id].name);
      if (!fresh.length) return;
      act((s) => {
        s.faceoff.joined = s.faceoff.joined || {};
        fresh.forEach((id) => { s.faceoff.nominees[id] = s.faceoff.joined[id] = buzz.players[id].name; });
      }, { undoable: false, rerender: false });
    },
    removePhone(teamId) {
      const p = buzz.players[teamId];
      if (!p || !confirm(`Remove ${p.name}'s phone from ${teamById(state, teamId).name}? They can join again.`)) return;
      net.send({ type: 'remove_player', teamId });
      act((s) => {
        delete s.faceoff.nominees[teamId];
        if (s.faceoff.joined) delete s.faceoff.joined[teamId];
      }, { undoable: false });
    },
    // Try out the face-off on its own. The real game waits inside the test game
    // (state.test.back), so it survives a refresh, a server restart or a second remote.
    startTest() {
      if (state.test) return;
      const back = clone(state);
      if (!['lobby', 'teams'].includes(back.phase) && !back.paused) freeze(back);
      save(LS_REALHIST, { gameId: state.gameId, history });
      history = []; save(LS_HISTORY, history);
      const teams = back.teams.length ? back.teams : G.randomTeams(['Player 1', 'Player 2', 'Player 3', 'Player 4'], 4);
      const s = freshState();
      Object.assign(s, {
        settings: clone(back.settings),
        teams: teams.map((t) => ({ ...t, score: 0 })),
        order: teams.map((t) => t.id),
        jackpot: back.settings.jackpotStart,
        round: back.settings.rounds,
        faceoff: { nominees: {}, correct: {}, locked: [], q: null },
        phase: 'faceoff_intro',
        version: state.version,
        test: { back },
      });
      handScoring = null; joinCode = false; menuOpen = false;
      commit(s, { undoable: false });
    },
    againTest() {
      act((s) => {
        s.teams.forEach((t) => { t.score = 0; });
        s.jackpot = s.settings.jackpotStart;
        Object.assign(s.faceoff, { correct: {}, locked: [], q: null, last: null, award: null });
        s.phase = 'faceoff_intro';
      }, { undoable: false });
      history = []; save(LS_HISTORY, history);
      render();
    },
    endTest() {
      if (!state.test) return;
      const back = state.test.back;
      back.settings = clone(state.settings); // settings changed while testing stay
      const kept = load(LS_REALHIST);
      history = kept && kept.gameId === back.gameId ? kept.history : [];
      save(LS_HISTORY, history);
      try { localStorage.removeItem(LS_REALHIST); } catch {}
      handScoring = null; joinCode = false; menuOpen = false;
      commit(back, { undoable: false });
    },
    // teams without a phone buzz at random moments within a second
    pretendBuzz() {
      state.teams.filter((t) => !buzz.players[t.id] && !state.faceoff.locked.includes(t.id))
        .forEach((t) => setTimeout(() => net.send({ type: 'pretend_buzz', teamId: t.id }), Math.random() * 900));
    },
    startFaceoff() {
      const q = pickQuestion('faceoff');
      if (!q) return toast('No face-off questions left');
      act((s) => {
        s.asked = (s.asked || []).concat(q.key);
        s.faceoff.correct = {};
        s.faceoff.locked = [];
        s.faceoff.q = q;
        s.faceoff.run = Math.random().toString(36).slice(2, 8);
        s.faceoff.qNum = 1;
        s.faceoff.last = null;
        s.faceoff.award = null;
        s.faceoff.openAt = now() + BUZZ_DELAY;
        s.faceoff.answerFrom = 0;
        s.faceoff.usedIds = [q.id];
        s.phase = 'faceoff';
      });
    },
    faceoffNext(s, last) {
      markUsed(s.faceoff.q && s.faceoff.q.id);
      s.faceoff.last = last;
      if ((s.faceoff.qNum || 1) >= s.settings.faceoffQuestions) return A.finishFaceoff(s);
      const q = pickQuestion('faceoff', null, null, s.asked);
      if (!q) return A.finishFaceoff(s);
      s.asked = (s.asked || []).concat(q.key);
      s.faceoff.locked = [];
      s.faceoff.q = q;
      s.faceoff.qNum = (s.faceoff.qNum || 1) + 1;
      s.faceoff.usedIds.push(q.id);
      s.faceoff.openAt = now() + BUZZ_DELAY;
      s.faceoff.answerFrom = 0;
    },
    faceoffCorrect(teamId) {
      act((s) => {
        const t = teamById(s, teamId);
        t.score += s.settings.faceoffPoints;
        s.faceoff.correct[teamId] = (s.faceoff.correct[teamId] || 0) + 1;
        A.faceoffNext(s, { teamId, answer: s.faceoff.q.answer, at: now() });
      });
    },
    faceoffWrong(teamId) {
      act((s) => {
        if (s.faceoff.locked.includes(teamId)) return false;
        if (G.buzzOrder(s, buzz).current === teamId) s.faceoff.answerFrom = now(); // the next in line starts now
        s.faceoff.locked.push(teamId);
      });
    },
    faceoffSkip() {
      act((s) => { A.faceoffNext(s, { teamId: null, answer: s.faceoff.q.answer, at: now() }); });
    },
    endFaceoff() {
      markUsed(state.faceoff.q && state.faceoff.q.id);
      act((s) => { s.faceoff.last = null; A.finishFaceoff(s); });
    },
    finishFaceoff(s) {
      const award = G.faceoffJackpot(s.faceoff.correct, s.teams, s.jackpot);
      award.winners.forEach((id) => { teamById(s, id).score += award.each; });
      s.faceoff.award = { ...award, pot: s.jackpot };
      if (award.winners.length) s.jackpot = 0;
      s.phase = 'faceoff_end';
    },
    startAwards() {
      const list = G.computeAwards(state.log, state.teams, state.faceoff, { questionsPerRound: state.settings.questionsPerRound });
      if (!list.length) return A.toFinal();
      act((s) => { s.awards = { list, idx: 0 }; s.phase = 'awards'; });
    },
    nextAward() {
      if (state.awards.idx + 1 >= state.awards.list.length) return A.toFinal();
      act((s) => { s.awards.idx += 1; });
    },
    toFinal() {
      act((s) => {
        const top = Math.max(...s.teams.map((t) => t.score));
        const tied = s.teams.filter((t) => t.score === top).map((t) => t.id);
        if (tied.length > 1) {
          const tq = pickQuestion('tiebreak', null, null, s.asked);
          if (tq) s.asked = (s.asked || []).concat(tq.key);
          s.tiebreak = { teamIds: tied, q: tq, showAnswer: false };
          s.phase = 'tiebreak';
        } else {
          s.final = { winnerIds: tied };
          s.phase = 'final';
        }
      });
    },
    tiebreakAnswer() { act((s) => { s.tiebreak.showAnswer = true; }); },
    tiebreakWinner(id) {
      markUsed(state.tiebreak.q && state.tiebreak.q.id);
      act((s) => { s.final = { winnerIds: [id], viaTiebreak: true }; s.phase = 'final'; });
    },
    adjust(teamId, d) {
      act((s) => { teamById(s, teamId).score += d; });
    },
    toggleOverlay() {
      act((s) => { s.overlay = s.overlay === 'scores' ? null : 'scores'; }, { undoable: false });
    },
    newGame() {
      if (!confirm('Start a new game? Scores will be cleared. Teams are kept.')) return;
      act((s) => {
        const keep = s.teams.map((t) => ({ ...t, score: 0 }));
        const settings = s.settings;
        Object.assign(s, freshState());
        s.settings = settings;
        s.jackpot = settings.jackpotStart;
        s.teams = keep;
        s.phase = keep.length ? 'teams' : 'lobby';
      });
    },
    resetEverything() {
      if (!confirm('Reset everything, including teams?')) return;
      history = []; save(LS_HISTORY, history);
      commit(freshState(), { undoable: false });
    },
    resetUsed() {
      if (!confirm('Mark all questions as unused?')) return;
      used = new Set(); save(LS_USED, []); toast('All questions are fresh again'); render();
    },
    reloadQuestions() { net.send({ type: 'reload_questions' }); toast('Reloading questions'); },
    tvMode(d) { act((s) => { s.settings.tvMode = d.mode; }, { undoable: false }); },
    setSetting(key, val) {
      const n = Math.round(Number(val));
      if (!Number.isFinite(n) || n <= 0) return;
      // no redraw: it would swallow the tap on Close or on the next box
      act((s) => { s.settings[key] = n; }, { undoable: false, rerender: false });
    },
    fullscreenTip() { toast('On the TV computer, click the TV page once, then press F11'); },
  };

  // ---- toast ----
  let toastTimer;
  function toast(msg) {
    let el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---- rendering ----
  const W = (k) => G.WEDGES[k] || { label: k, color: '#555' };
  const fmt = (n) => (n > 0 ? '+' : '') + n;
  // capped at the full time, so the count holds at 45 while a clip plays
  const remaining = (t) => (t ? Math.min(t.total, t.pausedRemaining != null ? t.pausedRemaining : Math.max(0, t.endsAt - now())) : 0);

  function header() {
    const s = state;
    const inGame = !['lobby', 'teams'].includes(s.phase);
    const dot = connStatus === 'connected' ? 'ok' : connStatus === 'connecting' ? 'wait' : 'bad';
    return `
      <header class="bar">
        <div class="conn ${dot}" title="${esc(connStatus)}"></div>
        <div class="bar-mid">
          ${inGame ? `<b>${phaseLabel(s)}</b>
          <span class="pot">Jackpot ${s.jackpot}</span>` : '<b>Spin &amp; Win Trivia</b>'}
        </div>
        <div class="tvs ${tvCount ? '' : 'none'}">TV ${tvCount ? '✓' : '✗'}</div>
        ${inGame ? `<button class="icon ${s.paused ? 'on' : ''}" data-a="pause" title="Pause game">${s.paused ? '▶' : '⏸'}</button>` : ''}
        <button class="icon" data-a="menu">☰</button>
      </header>
      ${s.paused ? `<div class="paused-bar"><span>⏸ Game paused. The TV is showing the break screen.</span><button class="primary" data-a="pause">▶ Resume game</button></div>` : ''}
      ${s.test ? '<div class="test-bar"><span>Testing the face-off. Nothing here counts.</span><button data-a="endTest">End test</button></div>' : ''}`;
  }
  function phaseLabel(s) {
    if (s.test) return 'FACE-OFF TEST';
    if (s.phase === 'rules') return 'How to play';
    if (s.current && s.current.practice && ['question', 'reveal'].includes(s.phase)) return 'Practice question';
    if (s.phase.startsWith('faceoff') || ['tiebreak', 'final', 'awards'].includes(s.phase)) return 'FINALE';
    return `Round ${s.round} · Q ${Math.min(s.qInRound + 1, s.settings.questionsPerRound)}/${s.settings.questionsPerRound}`;
  }

  function scoresPanel() {
    const s = state;
    if (!s.teams.length || ['lobby', 'teams'].includes(s.phase)) return '';
    const rows = G.standings(s.teams).map((t) => `
      <div class="score-row">
        <span class="swatch" style="background:${t.color}"></span>
        <span class="sname">${esc(t.name)}</span>
        <span class="spts">${t.score}</span>
        ${scoresOpen ? `<button class="sm" data-a="adjust" data-id="${t.id}" data-d="-5">−5</button><button class="sm" data-a="adjust" data-id="${t.id}" data-d="5">+5</button>` : ''}
      </div>`).join('');
    return `
      <section class="scores ${scoresOpen ? 'open' : ''}">
        <div class="scores-head" data-a="scores">
          <span>Scores</span><span class="hint">${scoresOpen ? 'tap to hide' : 'tap to adjust'}</span>
        </div>
        ${rows}
        <div class="row">
          <button class="ghost" data-a="undo" ${history.length ? '' : 'disabled'}>↶ Undo</button>
          <button class="ghost" data-a="overlay">${s.overlay === 'scores' ? 'Hide' : 'Show'} scores on TV</button>
        </div>
      </section>`;
  }

  function menu() {
    if (!menuOpen) return '';
    const s = state.settings;
    const setting = (k, label) => `<label class="setting">${label}<input type="number" inputmode="numeric" data-setting="${k}" value="${s[k]}"></label>`;
    const total = questions.length, fresh = questions.filter((q) => !used.has(q.id)).length;
    return `
      <div class="menu-back" data-a="menu"></div>
      <div class="menu">
        <h3>Menu</h3>
        <button data-a="undo" ${history.length ? '' : 'disabled'}>↶ Undo last action</button>
        <button data-a="overlay">${state.overlay === 'scores' ? 'Hide' : 'Show'} scoreboard on TV</button>
        ${state.test ? '<button data-a="endTest">End the face-off test</button>' : `<button data-a="startTest">Test the face-off</button>
        <button data-a="newGame">New game (keep teams)</button>
        <button data-a="resetEverything" class="danger">Reset everything</button>`}
        <h4>Questions</h4>
        <p class="muted">${fresh} of ${total} questions unused · ${categories().length} categories</p>
        <button data-a="reloadQuestions">Reload questions</button>
        <button data-a="resetUsed">Mark all questions unused</button>
        <h4>Settings</h4>
        ${setting('rounds', 'Rounds')}
        ${setting('questionsPerRound', 'Questions per round')}
        ${setting('answerSeconds', 'Answer time (seconds)')}
        ${setting('faceoffQuestions', 'Face-off questions')}
        ${setting('faceoffAnswerSeconds', 'Face-off answer time (seconds)')}
        ${setting('faceoffPoints', 'Face-off points per answer')}
        ${setting('baseValue', 'Points per correct answer')}
        <p class="muted">TV page: <b>${esc(location.origin)}/tv</b></p>
        <p class="muted">${wakeStatus()}</p>
        <button data-a="menu" class="primary">Close</button>
      </div>`;
  }

  function teamMarkButtons() {
    const c = state.current;
    const fastest = c.modifier === 'fastest';
    return state.teams.map((t) => {
      const r = c.results[t.id];
      const first = c.firstTeamId === t.id;
      const under = c.modifier === 'underdog' && (c.underdogIds || []).includes(t.id);
      if (c.eligibleIds && !c.eligibleIds.includes(t.id)) {
        return `<div class="mark-row locked" style="--tc:${t.color}"><span class="mname">${esc(t.name)} <em>sitting out</em></span></div>`;
      }
      return `
        <div class="mark-row" style="--tc:${t.color}">
          <span class="mname">${esc(t.name)}${under ? ' <em>underdog</em>' : ''}</span>
          ${fastest ? `<button class="first ${first ? 'on' : ''}" data-a="first" data-id="${t.id}">1st</button>` : ''}
          ${c.question.audio ? `
          <button class="part ${r && r.song ? 'on' : ''}" data-a="markPart" data-id="${t.id}" data-part="song">Song ✓</button>
          <button class="part ${r && r.artist ? 'on' : ''}" data-a="markPart" data-id="${t.id}" data-part="artist">Artist ✓</button>` : `
          <button class="yes ${r === true ? 'on' : ''}" data-a="mark" data-id="${t.id}" data-v="1">✓</button>
          <button class="no ${r === false || r === undefined ? 'on' : ''}" data-a="mark" data-id="${t.id}" data-v="0">✗</button>`}
        </div>`;
    }).join('');
  }

  function previewDeltas() {
    const c = state.current;
    const r = G.scoreQuestion(c, state.teams, state.jackpot);
    return state.teams.map((t) => `<span class="pv" style="--tc:${t.color}">${esc(t.name.split(' ').slice(-1)[0])} <b>${fmt(r.deltas[t.id])}</b></span>`).join('');
  }

  function tvModePicker() {
    const cur = state.settings.tvMode || 'auto';
    const modes = [['auto', 'Automatic'], ['full', 'Full effects'], ['lite', 'Lighter']];
    return `
          <label class="lbl">TV mode</label>
          <div class="seg">${modes.map(([k, label]) => `<button class="${cur === k ? 'on' : ''}" data-a="tvMode" data-mode="${k}">${label}</button>`).join('')}</div>
          <p class="muted">Lighter runs smoother on a smart TV's own browser. Automatic picks it for smart TVs.</p>`;
  }

  function teamPlayers(t) {
    const p = pickedPlayer();
    const mine = p && p.teamId === t.id;
    const swapTarget = p && p.swap && !mine;
    const adding = addingTo === t.id;
    return `
              <div class="chips">
                ${t.players.map((name, i) => `<button class="chip ${mine && p.idx === i ? 'on' : ''} ${swapTarget ? 'target' : ''}" data-a="player" data-id="${t.id}" data-i="${i}">${esc(name)}</button>`).join('')}
                <button class="chip add" data-a="addOpen" data-id="${t.id}">${adding ? 'Close' : '+ Add'}</button>
              </div>
              ${adding ? `
              <div class="pedit row">
                <input id="addname" data-id="${t.id}" placeholder="New player's name" autocomplete="off" enterkeyhint="done">
                <button class="primary" data-a="addPlayer" data-id="${t.id}">Add</button>
              </div>` : ''}
              ${mine ? `
              <div class="pedit">
                ${p.swap ? `<p class="gold">Now tap the player to swap with ${esc(p.name)}.</p>
                <button data-a="swapMode">Cancel swap</button>` : `
                <label class="lbl" for="pname">Name</label>
                <input id="pname" value="${esc(p.name)}" autocomplete="off" enterkeyhint="done">
                <span class="lbl">Move to</span>
                <div class="moves">${state.teams.filter((o) => o.id !== t.id).map((o) => `<button style="border-color:${o.color}" data-a="moveTo" data-id="${o.id}">${esc(o.name)} <small>(${o.players.length})</small></button>`).join('')}</div>
                <div class="row">
                  <button data-a="swapMode">⇄ Swap</button>
                  <button data-a="removePlayer">Remove</button>
                  <button data-a="closePlayer">Done</button>
                </div>`}
              </div>` : ''}`;
  }

  function body() {
    const s = state;
    switch (s.phase) {
      case 'lobby':
        return `
          <h2>Set up teams</h2>
          <label class="lbl">Players (one per line or comma separated)</label>
          <textarea id="players" rows="10" placeholder="Alex&#10;Sam&#10;Jordan&#10;...">${esc(draftPlayers)}</textarea>
          <label class="lbl">Number of teams</label>
          <div class="seg">${[2, 3, 4, 5, 6].map((n) => `<button class="${draftTeamCount === n ? 'on' : ''}" data-a="teamCount" data-n="${n}">${n}</button>`).join('')}</div>
          <button class="primary big" data-a="makeTeams">🎲 Randomise teams</button>
          <p class="muted">${questions.length ? `${mainQs().length} questions in ${categories().length} categories loaded.` : 'Loading questions…'}</p>
          ${tvModePicker()}
          ${categoryPicker()}`;
      case 'teams':
        return `
          <h2>Teams</h2>
          <p class="muted">Tap a player to move, swap, rename or remove them. Edit a team name by typing over it.</p>
          ${s.teams.map((t) => `
            <div class="team-card" style="--tc:${t.color}">
              <input class="tname" data-rename="${t.id}" value="${esc(t.name)}">
              ${teamPlayers(t)}
            </div>`).join('')}
          <div class="row">
            <button data-a="reshuffle">🔀 Re-shuffle</button>
            <button data-a="newNames">🏷️ New names</button>
          </div>
          ${tvModePicker()}
          ${categoryPicker()}
          <button class="ghost" data-a="backToLobby">← Edit players</button>
          <button class="primary big" data-a="lockTeams">Lock teams &amp; start</button>
          <p class="muted">Next: the “How to play” slides and a practice question.</p>`;
      case 'rules': {
        const i = s.rulesSlide || 0, r = G.RULES[i], last = i === G.RULES.length - 1;
        return `
          <h2>How to play</h2>
          <p class="muted">Slide ${i + 1} of ${G.RULES.length} is on the TV. Explain it, then tap Next.</p>
          <div class="qbox">${r.icon} ${esc(r.title)}</div>
          <div class="row">
            <button data-a="rulesBack" ${i === 0 ? 'disabled' : ''}>← Back</button>
            ${last ? '' : '<button class="primary" data-a="rulesNext">Next →</button>'}
          </div>
          ${last ? `<button class="primary big" data-a="startPractice">✏️ Practice question (doesn't count)</button>` : ''}
          <button class="${last ? 'big' : 'ghost'}" data-a="toRound1">${last ? 'Skip practice, start round 1' : 'Skip to round 1'}</button>`;
      }
      case 'awards': {
        const a = s.awards, w = a.list[a.idx], last = a.idx + 1 >= a.list.length;
        return `
          <h2>Awards</h2>
          <p class="muted">Award ${a.idx + 1} of ${a.list.length} is on the TV.</p>
          <div class="qbox">${w.icon} ${esc(w.title)}<br><b>${w.player ? `${esc(w.player)} · ` : ''}${w.teamIds.map((id) => esc(teamById(s, id).name)).join(' & ')}</b><br><small>${esc(w.detail)}</small></div>
          <button class="primary big" data-a="nextAward">${last ? 'Reveal final scores 🏆' : 'Next award →'}</button>
          ${last ? '' : '<button class="ghost" data-a="toFinal">Skip to final scores</button>'}`;
      }
      case 'round_intro':
        return `
          <h2>Round ${s.round}</h2>
          <p class="muted">The TV is showing this round's wheel. Questions this round: <b>${roundLevels().join(' & ')}</b>.</p>
          <div class="wedge-list">${Object.entries(countWedges(s.wheel.wedges)).map(([k, n]) => `<span style="--wc:${W(k).color}">${W(k).label} ×${n}</span>`).join('')}</div>
          <p>First, the teams draft ${G.DRAFT_SLOTS} wedges onto the wheel.</p>
          <button class="primary big" data-a="startDraft">Start the wheel draft</button>
          <button class="ghost" data-a="toTurn">Skip the draft (empty slots become Normal)</button>`;
      case 'draft': {
        const d = s.draft;
        const done = !s.wheel.wedges.includes('empty');
        const picker = done ? null : teamById(s, A.draftPicker(s));
        return `
          <h2>Wheel draft · round ${s.round}</h2>
          <div class="wedge-list">${d.picks.map((p) => `<span style="--wc:${W(p.k).color}">${W(p.k).label} <small>(${esc(teamById(s, p.teamId).name)})</small></span>`).join('') || '<span class="muted">No picks yet</span>'}</div>
          ${done ? `<p>The wheel is full!</p><button class="primary big" data-a="toTurn">Start round ${s.round}</button>` : `
          <h3 style="color:${picker.color}">${esc(picker.name)} pick ${d.pick + 1} of ${G.DRAFT_SLOTS}</h3>
          ${d.options.map((k) => `<button class="cat big draftopt" style="--wc:${W(k).color}" data-a="draftPick" data-k="${k}">${W(k).label}<small>${esc(W(k).desc)}</small></button>`).join('')}
          <button class="ghost" data-a="redeal">🔀 Deal different options</button>`}`;
      }
      case 'turn':
        return `
          <h2 style="color:${chooser(s).color}">${esc(chooser(s).name)}</h2>
          <p>They choose the category. Spin first so they know the stakes.</p>
          <button class="primary huge" data-a="spin">🎡 SPIN</button>`;
      case 'spinning': {
        const landed = s.wheel.stopAt && G.wheelLanded(s.wheel, now());
        if (!s.wheel.stopAt) {
          return `
            <h2 style="color:${chooser(s).color}">${esc(chooser(s).name)}</h2>
            <p>Tap STOP when they shout “Stop!”</p>
            <button class="danger huge" data-a="stop">✋ STOP</button>`;
        }
        const k = s.current.modifier;
        return `
          <h2>The wheel is slowing…</h2>
          <div class="result-chip" style="--wc:${W(k).color}; color:${dark(W(k).color) ? '#fff' : '#111'}">${landed ? W(k).label : '…'}</div>
          <p class="muted" data-wheel-status>${landed ? esc(W(k).desc) : 'Wait for it to land on the TV'}</p>
          <button class="primary big" data-a="showCategories" ${landed ? '' : 'disabled'} data-needs-landed>Show categories</button>`;
      }
      case 'categories':
        return `
          <h2 style="color:${chooser(s).color}">${esc(chooser(s).name)} choose…</h2>
          <div class="result-chip small" style="--wc:${W(s.current.modifier).color}; color:${dark(W(s.current.modifier).color) ? '#fff' : '#111'}">${W(s.current.modifier).label}</div>
          ${s.current.modifier === 'blindpick' ? '<p class="muted">Blind pick: the TV shows cards 1, 2, 3 face down. Tap the card number they call.</p>' : ''}
          ${s.offered.map((c, i) => {
            const lvl = Math.min(s.heat[c] || 0, s.settings.heatMaxLevel);
            return `<button class="cat big" data-a="choose" data-cat="${esc(c)}">${s.current.modifier === 'blindpick' ? `Card ${i + 1} · ` : ''}${esc(c)}<span class="heat">${'🔥'.repeat(lvl)}${lvl ? ` +${G.heatBonus(lvl, s.settings)}` : ''}</span></button>`;
          }).join('')}`;
      case 'question': {
        const c = s.current;
        return `
          <div class="qmeta"><span>${esc(c.category)}${c.question.difficulty ? ` · ${esc(c.question.difficulty)}` : ''}</span><span class="result-chip small" style="--wc:${W(c.modifier).color}; color:${dark(W(c.modifier).color) ? '#fff' : '#111'}">${c.practice ? 'Practice' : c.isFollowup ? 'Follow-up' : W(c.modifier).label}${c.ownerId && c.modifier === 'doubledown' ? ` · ${esc(teamById(s, c.ownerId).name)}` : ''}</span><span>${c.practice ? 'no points' : c.modifier === 'jackpot' ? `${c.value} pts + pot ${s.jackpot}` : `${c.value} pts`}</span></div>
          ${c.practice ? '<p class="gold">Practice question: it doesn\'t count. Run it like a real one.</p>' : ''}
          <div class="qbox">${esc(c.question.question)}${c.question.image ? `<img class="qshot" src="/img/movies/${encodeURIComponent(c.question.image)}" alt="">` : ''}</div>
          <button class="ghost newq" data-a="swap">🔄 New question <small>(same category)</small></button>
          ${c.question.audio ? `<button class="primary big" data-a="playClip">${c.clip ? '↻ Play clip again' : '▶ Play clip on TV'}</button>
          <p class="muted" data-clip-status>${clipStatus(s)}</p>` : ''}
          ${c.question.audio
            ? `<div class="abox">Song: <b>${esc(c.question.answer)}</b><br>Artist: <b>${esc(c.question.artist || '(not set)')}</b><br><small>Half the points for the song, half for the artist.</small></div>`
            : `<div class="abox">Answer: <b>${esc(c.question.answer)}</b></div>`}
          ${c.question.reused ? '<p class="warn">All questions in this category have been used; this is a repeat.</p>' : ''}
          <div class="timer-row">
            <span class="timer" data-timer>${Math.ceil(remaining(s.timer) / 1000)}</span>
            <button data-a="pause">${s.paused ? '▶ Resume' : '⏸ Pause'}</button>
            <button data-a="addTime">+15s</button>
            <button data-a="endTimer">Boards up!</button>
          </div>
          <h3>Mark answers ${c.modifier === 'fastest' ? '<small>(tap 1st for the fastest correct team)</small>' : ''}</h3>
          ${teamMarkButtons()}
          ${c.practice ? '' : `<div class="preview">${previewDeltas()}</div>`}
          <button class="primary big" data-a="reveal">${c.practice ? 'Reveal answer' : 'Reveal answer &amp; score'}</button>`;
      }
      case 'reveal': {
        const c = s.current;
        const last = s.qInRound + 1 >= s.settings.questionsPerRound;
        return `
          <h2>Answer: ${esc(c.question.answer)}${c.question.artist ? ` <small>by ${esc(c.question.artist)}</small>` : ''}</h2>
          <div class="deltas">${s.teams.map((t) => `<div style="--tc:${t.color}"><span>${esc(t.name)}</span><b class="${c.deltas[t.id] < 0 ? 'neg' : ''}">${fmt(c.deltas[t.id])}</b></div>`).join('')}</div>
          ${c.jackpotPaid ? `<p class="gold">Jackpot of ${c.jackpotPaid} paid out!</p>` : ''}
          ${c.mysteryAs ? `<p class="gold">Mystery was: ${W(c.mysteryAs).label}</p>` : ''}
          ${c.followupFor ? `<button class="primary big" data-a="startFollowup">Follow-up question (+10) for ${c.followupFor.map((id) => esc(teamById(s, id).name)).join(', ')}</button>` : ''}
          <button class="${c.followupFor ? 'ghost' : 'primary big'}" data-a="nextQuestion">${c.practice ? 'Start round 1 →' : last ? 'End of round → scoreboard' : 'Next question'}</button>
          ${c.practice ? '' : '<button class="ghost" data-a="undo">↶ Undo scoring (fix a mark)</button>'}`;
      }
      case 'scoreboard':
        return `
          <h2>End of round ${s.round}</h2>
          <p class="muted">The TV is showing the scoreboard.</p>
          <button class="primary big" data-a="afterScoreboard">${s.round < s.settings.rounds ? `Go to round ${s.round + 1}` : 'Start the finale'}</button>`;
      case 'faceoff_intro':
        return `
          <h2>Face-off finale</h2>
          <p>Each team sends one player up. They scan the code on the TV with their phone and pick their team.</p>
          ${s.teams.map((t) => `<label class="lbl" style="color:${t.color}">${esc(t.name)}</label>
            <input class="nominee" data-nominee="${t.id}" value="${esc(s.faceoff.nominees[t.id] || '')}" placeholder="Player name">
            <div class="seat" data-seat="${t.id}">${seatLine(t.id)}</div>`).join('')}
          ${joinCodeBox()}
          <p class="muted">${s.settings.faceoffQuestions} questions · ${s.settings.faceoffPoints} points per answer · leftover Jackpot (${s.jackpot}) goes to whoever gets the most right.</p>
          <p class="muted">A team without a phone can still play: you score it by hand.</p>
          <button class="primary huge" data-a="startFaceoff">▶ START</button>`;
      case 'faceoff': {
        const f = s.faceoff;
        const hand = handShown();
        const allOut = f.locked.length >= s.teams.length;
        return `
          <div class="fo-head"><b>Question ${f.qNum} of ${s.settings.faceoffQuestions}</b><span class="muted">${phonesLine(s)}</span></div>
          ${f.q ? `<div class="qbox">${esc(f.q.question)}</div><div class="abox">Answer: <b>${esc(f.q.answer)}</b></div>` : '<p class="warn">Out of face-off questions!</p>'}
          ${buzzPanel(s)}
          ${s.test && s.teams.some((t) => !buzz.players[t.id]) ? '<button class="big-ish" data-a="pretendBuzz">Pretend the teams without a phone buzz</button>' : ''}
          <div class="row"><button class="${allOut ? 'primary' : ''}" data-a="foSkip" ${f.q ? '' : 'disabled'}>${allOut ? 'Nobody got it, next' : 'Skip'} ⏭</button><button class="ghost" data-a="endFaceoff">End now</button></div>
          <button class="ghost big-ish" data-a="foHand">${hand ? 'Hide' : 'Show'} score by hand</button>
          ${hand ? s.teams.map((t) => {
            const locked = f.locked.includes(t.id);
            return `<div class="mark-row ${locked ? 'locked' : ''}" style="--tc:${t.color}">
              <span class="mname">${esc(playerName(s, t.id))} <em>${f.correct[t.id] || 0}</em></span>
              <button class="yes" data-a="foCorrect" data-id="${t.id}" ${locked || !f.q ? 'disabled' : ''}>✓</button>
              <button class="no" data-a="foWrong" data-id="${t.id}" ${locked || !f.q ? 'disabled' : ''}>✗</button>
            </div>`;
          }).join('') : ''}
          ${joinCodeBox()}`;
      }
      case 'faceoff_end': {
        const a = s.faceoff.award;
        return `
          <h2>Face-off over!</h2>
          ${s.faceoff.last ? `<p class="muted">Last answer: ${esc(s.faceoff.last.answer)}</p>` : ''}
          ${a.winners.length ? `<p class="gold">Jackpot ${a.pot}: ${a.winners.map((id) => esc(teamById(s, id).name)).join(' & ')} get +${a.each}</p>` : '<p class="muted">No jackpot awarded.</p>'}
          ${s.test ? `<button class="primary big" data-a="againTest">Test it again</button>
          <button class="big" data-a="endTest">End test${s.test.back.teams.length ? ', back to my game' : ''}</button>` : `<button class="primary big" data-a="startAwards">🏅 Show the awards</button>
          <button class="ghost" data-a="toFinal">Skip awards, reveal final scores</button>`}`;
      }
      case 'tiebreak': {
        const tb = s.tiebreak;
        return `
          <h2>Tiebreaker!</h2>
          <p>Tied teams write a number. Closest wins.</p>
          ${tb.q ? `<div class="qbox">${esc(tb.q.question)}</div><div class="abox">Answer: <b>${esc(tb.q.answer)}</b></div>` : '<p class="warn">No tiebreaker questions loaded; ask one of your own.</p>'}
          <button data-a="tbAnswer" ${tb.showAnswer ? 'disabled' : ''}>Show answer on TV</button>
          <h3>Who was closest?</h3>
          ${tb.teamIds.map((id) => `<button class="big" style="border-color:${teamById(s, id).color}" data-a="tbWinner" data-id="${id}">${esc(teamById(s, id).name)}</button>`).join('')}`;
      }
      case 'final':
        return `
          <h2>🏆 ${s.final.winnerIds.map((id) => esc(teamById(s, id).name)).join(' & ')} win!</h2>
          <p class="muted">The TV is celebrating.</p>
          <button class="big" data-a="newGame">New game (keep teams)</button>`;
      default:
        return `<p>Unknown screen. <button data-a="resetEverything">Reset</button></p>`;
    }
  }

  // ---- face-off buzzers ----
  const playerName = (s, id) => s.faceoff.nominees[id] || teamById(s, id).name;
  const handShown = () => (handScoring == null ? !Object.keys(buzz.players).length : handScoring);
  function seatLine(id) {
    const p = buzz.players[id];
    if (!p) return '<span class="muted">No phone yet</span>';
    return `<span class="${p.online ? 'on' : 'off'}">${p.online ? '✓ Phone ready' : '✗ Phone asleep or disconnected'}</span><button class="sm" data-a="removePhone" data-id="${id}">Remove</button>`;
  }
  function phonesLine(s) {
    const off = s.teams.filter((t) => buzz.players[t.id] && !buzz.players[t.id].online);
    return off.length ? `<span class="warn">Phone off: ${off.map((t) => esc(playerName(s, t.id))).join(', ')}</span>` : `${Object.keys(buzz.players).length} phones`;
  }
  function joinCodeBox() {
    return `<button class="ghost big-ish" data-a="joinCode">${joinCode ? 'Hide' : 'Show'} the join code here</button>
      ${joinCode ? `<div class="joincode"><img src="/buzz-qr.svg" alt="QR code"><p>${esc(location.host)}/buzz</p></div>` : ''}`;
  }
  const answerLeft = (s) => Math.max(0, Math.ceil(s.settings.faceoffAnswerSeconds - (now() - G.buzzOrder(s, buzz).since) / 1000)) || 'Time!';
  function buzzPanel(s) {
    const o = G.buzzOrder(s, buzz);
    const t = o.current && teamById(s, o.current);
    const queue = o.list.map((b, i) => `<li class="${b.locked ? 'out' : b.teamId === o.current ? 'now' : ''}" style="--tc:${teamById(s, b.teamId).color}">
        <span>${i + 1}. ${esc(playerName(s, b.teamId))}</span><em>${b.locked ? 'wrong' : i ? `+${(b.behind / 1000).toFixed(2)}s` : 'first'}</em></li>`).join('');
    return `<div class="buzz-panel" ${t ? `style="--tc:${t.color}"` : ''}>
      ${t ? `<div class="buzz-now"><div><b>${esc(playerName(s, t.id))}</b><span>${esc(t.name)}</span></div><i data-answer-left>${answerLeft(s)}</i></div>
        <div class="row"><button class="judge right" data-a="foCorrect" data-id="${t.id}">✓ Right</button><button class="judge wrong" data-a="foWrong" data-id="${t.id}">✗ Wrong</button></div>`
        : `<div class="buzz-wait">${o.list.length ? 'Nobody else has buzzed yet' : 'Waiting for a buzz…'}</div>`}
      ${queue ? `<ol>${queue}</ol>` : ''}</div>`;
  }
  function onBuzzers(msg) {
    buzz = msg;
    A.takeNames();
    if (state.phase === 'faceoff') return render();
    if (state.phase !== 'faceoff_intro') return;
    // no full redraw here: the host may be typing a name
    state.teams.forEach((t) => {
      const line = document.querySelector(`[data-seat="${t.id}"]`);
      const box = document.querySelector(`[data-nominee="${t.id}"]`);
      if (line) line.innerHTML = seatLine(t.id);
      if (box && box !== document.activeElement) box.value = state.faceoff.nominees[t.id] || '';
    });
  }

  function countWedges(list) {
    const c = {};
    for (const k of list) c[k] = (c[k] || 0) + 1;
    return c;
  }

  function render() {
    const scrollY = window.scrollY;
    app.innerHTML = `${header()}<main>${body()}</main>${scoresPanel()}${menu()}`;
    window.scrollTo(0, scrollY);
  }

  function clipStatus(s) {
    const c = s.current, q = c && c.question;
    if (!q || !q.audio) return '';
    if (!c.clip) return `Clip is ${Math.round(q.duration)}s. Tap Play when everyone is ready; the timer starts when it ends.`;
    const left = c.clip.startedAt + q.duration * 1000 - now();
    if (left > 0) return `Clip playing… ${Math.ceil(left / 1000)}s`;
    return 'Clip finished. You can play it again; the timer keeps running.';
  }


  // live-updating bits without a full re-render
  function tick() {
    const s = state;
    if (s.phase === 'question' && s.timer) {
      const el = document.querySelector('[data-timer]');
      if (el) el.textContent = Math.ceil(remaining(s.timer) / 1000);
      const cs = document.querySelector('[data-clip-status]');
      if (cs) { const txt = clipStatus(s); if (cs.textContent !== txt) cs.textContent = txt; }
    }
    if (s.phase === 'spinning' && s.wheel.stopAt) {
      const btn = document.querySelector('[data-needs-landed]');
      if (btn && btn.disabled && G.wheelLanded(s.wheel, now())) render();
    }
    if (s.phase === 'faceoff') {
      const el = document.querySelector('[data-answer-left]');
      if (el) el.textContent = answerLeft(s);
    }
  }
  setInterval(tick, 200);

  // ---- keep the phone screen on during the game ----
  let wakeLock = null;
  const wakeSupported = 'wakeLock' in navigator;
  async function keepAwake() {
    if (!wakeSupported || document.visibilityState !== 'visible') return;
    if (wakeLock && !wakeLock.released) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { /* needs a tap first on some phones; the next tap retries */ }
  }
  function wakeStatus() {
    if (!wakeSupported) return '⚠️ This browser can\'t keep the screen on. Set Auto-Lock to Never (Settings › Display &amp; Brightness) for the game.';
    return wakeLock && !wakeLock.released ? '✓ Screen stays on while this page is open.' : 'Screen stays on after your next tap.';
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
  document.addEventListener('click', keepAwake, true);
  document.addEventListener('touchend', keepAwake, true);
  keepAwake();

  // ---- events ----
  // Buttons that move the game along. For a moment after one is tapped, other taps
  // are ignored, so an accidental double tap can't hit the next screen's button.
  const STEPS = new Set(['makeTeams', 'lockTeams', 'backToLobby', 'toRound1', 'startPractice', 'startDraft', 'draftPick', 'toTurn', 'spin', 'stop',
    'showCategories', 'choose', 'swap', 'reveal', 'startFollowup', 'nextQuestion', 'afterScoreboard', 'startFaceoff', 'foCorrect', 'foWrong', 'foSkip',
    'endFaceoff', 'startTest', 'endTest', 'againTest', 'startAwards', 'nextAward', 'toFinal', 'tbWinner']);
  const DOUBLE_TAP_MS = 400;
  let lastStepAt = 0;
  // what still works while the TV shows the break screen
  const OK_PAUSED = new Set(['menu', 'scores', 'undo', 'overlay', 'adjust', 'pause', 'mark', 'markPart', 'first',
    'newGame', 'resetEverything', 'resetUsed', 'reloadQuestions', 'startTest', 'endTest']);

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    if (Date.now() - lastStepAt < DOUBLE_TAP_MS) return;
    if (state.paused && !OK_PAUSED.has(b.dataset.a)) return toast('The game is paused. Tap Resume first');
    if (STEPS.has(b.dataset.a)) lastStepAt = Date.now();
    const id = b.dataset.id;
    switch (b.dataset.a) {
      case 'menu': menuOpen = !menuOpen; render(); break;
      case 'scores': scoresOpen = !scoresOpen; render(); break;
      case 'undo': menuOpen = false; undo(); break;
      case 'overlay': A.toggleOverlay(); break;
      case 'adjust': A.adjust(id, Number(b.dataset.d)); break;
      case 'teamCount': draftTeamCount = Number(b.dataset.n); render(); break;
      case 'makeTeams': A.makeTeams(); break;
      case 'reshuffle': A.reshuffle(); break;
      case 'newNames': A.newNames(); break;
      case 'player': A.pickPlayer(id, Number(b.dataset.i)); break;
      case 'moveTo': A.movePlayer(id); break;
      case 'swapMode': if (picked) picked.swap = !picked.swap; render(); break;
      case 'removePlayer': A.removePlayer(); break;
      case 'closePlayer': picked = null; render(); break;
      case 'addOpen': {
        addingTo = addingTo === id ? null : id;
        picked = null;
        render();
        const box = document.getElementById('addname');
        if (box) box.focus();
        break;
      }
      case 'addPlayer': A.addPlayers(id, document.getElementById('addname').value); break;
      case 'backToLobby': A.backToLobby(); break;
      case 'lockTeams': A.lockTeams(); break;
      case 'toTurn': A.toTurn(); break;
      case 'startDraft': A.startDraft(); break;
      case 'draftPick': A.draftPick(b.dataset.k); break;
      case 'redeal': A.redeal(); break;
      case 'startFollowup': A.startFollowup(); break;
      case 'spin': A.spin(); break;
      case 'stop': A.stop(); break;
      case 'showCategories': A.showCategories(); break;
      case 'choose': A.chooseCategory(b.dataset.cat); break;
      case 'swap': A.swapQuestion(); break;
      case 'pause': A.togglePause(); break;
      case 'rulesNext': A.rulesGo(1); break;
      case 'rulesBack': A.rulesGo(-1); break;
      case 'startPractice': A.startPractice(); break;
      case 'toRound1': A.toRound1(); break;
      case 'startAwards': A.startAwards(); break;
      case 'nextAward': A.nextAward(); break;
      case 'playClip': A.playClip(); break;
      case 'addTime': A.addTime(); break;
      case 'endTimer': A.endTimer(); break;
      case 'mark': A.mark(id, b.dataset.v === '1'); break;
      case 'markPart': A.markPart(id, b.dataset.part); break;
      case 'first': A.setFirst(id); break;
      case 'reveal': A.reveal(); break;
      case 'nextQuestion': A.nextQuestion(); break;
      case 'afterScoreboard': A.afterScoreboard(); break;
      case 'startFaceoff': A.startFaceoff(); break;
      case 'startTest': A.startTest(); break;
      case 'againTest': A.againTest(); break;
      case 'endTest': A.endTest(); break;
      case 'pretendBuzz': A.pretendBuzz(); break;
      case 'foCorrect': A.faceoffCorrect(id); break;
      case 'foWrong': A.faceoffWrong(id); break;
      case 'foSkip': A.faceoffSkip(); break;
      case 'foHand': handScoring = !handShown(); render(); break;
      case 'joinCode': joinCode = !joinCode; render(); break;
      case 'removePhone': A.removePhone(id); break;
      case 'endFaceoff': A.endFaceoff(); break;
      case 'toFinal': A.toFinal(); break;
      case 'tbAnswer': A.tiebreakAnswer(); break;
      case 'tbWinner': A.tiebreakWinner(id); break;
      case 'tvMode': A.tvMode(b.dataset); break;
      case 'catsOpen': catsOpen = !catsOpen; render(); break;
      case 'toggleCat': toggleCat(b.dataset.cat); break;
      case 'allCats': allCats(true); break;
      case 'newGame': menuOpen = false; A.newGame(); break;
      case 'resetEverything': menuOpen = false; A.resetEverything(); break;
      case 'resetUsed': A.resetUsed(); break;
      case 'reloadQuestions': A.reloadQuestions(); break;
    }
  });

  app.addEventListener('input', (e) => {
    if (e.target.id === 'players') { draftPlayers = e.target.value; localStorage.setItem(LS_PLAYERS, draftPlayers); }
    // show the new name as it is typed, so nothing shifts under the next tap
    if (e.target.id === 'pname') { const el = document.querySelector('.chip.on'); if (el) el.textContent = e.target.value; }
  });
  app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.target.id === 'addname') A.addPlayers(e.target.dataset.id, e.target.value);
    if (e.target.id === 'pname') e.target.blur(); // saves through the change event
  });
  app.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.rename) A.rename(t.dataset.rename, t.value);
    if (t.id === 'pname' && !A.renamePlayer(t.value)) {
      const p = pickedPlayer(), el = document.querySelector('.chip.on');
      if (p) { t.value = p.name; if (el) el.textContent = p.name; }
    }
    if (t.dataset.nominee) A.setNominee(t.dataset.nominee, t.value);
    if (t.dataset.setting) { A.setSetting(t.dataset.setting, t.value); t.value = state.settings[t.dataset.setting]; }
  });

  // ---- connection ----
  function adopt(remote) {
    if (remote.gameId !== state.gameId) { history = []; save(LS_HISTORY, history); }
    state = remote;
    const upgraded = G.upgradeSettings(state.settings);
    save(LS_STATE, state);
    return upgraded;
  }
  const net = new Net({
    role: 'host',
    pin: localStorage.getItem(LS_PIN) || '',
    onStatus(s) { connStatus = s; const el = document.querySelector('.conn'); if (el) el.className = 'conn ' + (s === 'connected' ? 'ok' : s === 'connecting' ? 'wait' : 'bad'); },
    onWelcome(msg) {
      if (msg.questions) questions = msg.questions;
      const remote = msg.state;
      const newer = remote && (remote.gameId === state.gameId ? remote.version > state.version : (remote.at || 0) > (state.at || 0));
      if (newer) {
        if (adopt(remote)) net.send({ type: 'state', state });
      } else {
        // server is empty (restarted) or behind: send our copy
        net.send({ type: 'state', state });
      }
      render();
      A.takeNames();
    },
    onOther(msg) { if (msg.type === 'buzzers') onBuzzers(msg); },
    // another phone or browser with the remote open made a move: follow it
    onState(remote) { if (remote) { adopt(remote); render(); } },
    onQuestions(qs) { questions = qs; toast(`${qs.length} questions loaded`); render(); },
    onPresence(p) { tvCount = p.tvs; const el = document.querySelector('.tvs'); if (el) { el.textContent = `TV ${tvCount ? '✓' : '✗'}`; el.classList.toggle('none', !tvCount); } },
    onAuthError() {
      const pin = prompt('Enter the host PIN');
      if (pin != null) { localStorage.setItem(LS_PIN, pin); location.reload(); }
    },
  });

  render();
})();
