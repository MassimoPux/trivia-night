// TV display: draws whatever the host's state says, with the wheel,
// timers, sounds and animations worked out locally.
(function () {
  const G = window.Game;
  const S = window.Sound;
  const stage = document.getElementById('stage');
  const screenEl = document.getElementById('screen');
  const overlayEl = document.getElementById('overlay');
  const statusEl = document.getElementById('status');

  // Smart TVs have weak graphics, so they get a lighter show: no endless background
  // animations and simple fades. The host can choose; "auto" goes by the browser.
  const WEAK_TV = /Tizen|SMART-?TV|Web0S|WebOS|HbbTV|BRAVIA|GoogleTV|Android TV|AFT[A-Z]|CrKey/i.test(navigator.userAgent)
    || !(window.CSS && CSS.supports('inset', '0'));
  let LITE = false;
  function setMode(mode) {
    LITE = mode === 'lite' || (mode !== 'full' && WEAK_TV);
    document.documentElement.classList.toggle('lite', LITE);
  }
  setMode('auto');

  let state = null;
  let prev = null;
  let lastWedgeIdx = null;
  let landedKey = null;
  let lastBeepSecond = null;
  let lastFoSecond = null;
  let flashed = null; // question whose first buzz has been shown before its name
  let buzz = { key: null, list: [], players: {} }; // face-off buzzers, from the server
  let nextTickAt = 0;
  let tickAlt = false;
  let renderedKey = '';
  const shotUrl = (q) => '/img/movies/' + encodeURIComponent(q.image);

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Many smart TVs have no emoji font, so emojis are shown as pictures (public/img/emoji).
  const emojiUrl = (e) => `/img/emoji/${e.codePointAt(0).toString(16)}.svg`;
  const emoji = (e) => `<img class="emoji" src="${emojiUrl(e)}" alt="">`;
  const W = (k) => G.WEDGES[k] || { label: k, short: k, color: '#555', desc: '' };
  const teamById = (id) => state.teams.find((t) => t.id === id);
  const chooser = () => teamById(state.order[state.turnIndex % Math.max(1, state.order.length)]);
  const fmt = (n) => (n > 0 ? '+' : '') + n;

  // have the bomb's pictures ready before they are needed
  ['💣', '💥'].forEach((e) => { new Image().src = emojiUrl(e); });

  // ---- scale the 1920x1080 stage to fit the screen ----
  function fit() {
    const s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.transform = `translate(-50%, -50%) scale(${s})`;
  }
  window.addEventListener('resize', fit);
  fit();

  // ---- start overlay (needed so the browser allows sound) ----
  const startEl = document.getElementById('start');
  startEl.addEventListener('click', () => {
    S.unlock();
    startEl.remove();
    const el = document.documentElement;
    // older TV browsers only have the webkit name, which gives no promise back
    const goFull = el.requestFullscreen || el.webkitRequestFullscreen;
    const done = goFull && goFull.call(el);
    if (done && done.catch) done.catch(() => {});
    keepAwake();
  });
  // keep the TV computer from dimming or sleeping mid-game
  let wakeLock = null;
  async function keepAwake() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || (wakeLock && !wakeLock.released)) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
  }
  document.addEventListener('visibilitychange', keepAwake);

  // ---- pieces ----
  function scoreStrip(highlight) {
    if (!state.teams.length) return '';
    return `<div class="strip">${state.teams.map((t) => `
      <div class="strip-team ${highlight === t.id ? 'hl' : ''}" style="--tc:${t.color}">
        <span class="st-name">${esc(t.name)}</span><span class="st-score">${t.score}</span>
      </div>`).join('')}</div>`;
  }

  function topBar() {
    const finale = state.phase.startsWith('faceoff') || ['tiebreak', 'final', 'awards'].includes(state.phase);
    return `<div class="topbar">
      <div class="logo-sm">SPIN <span>&amp;</span> WIN</div>
      <div class="tb-round">${state.current && state.current.practice && ['question', 'reveal'].includes(state.phase) ? 'PRACTICE QUESTION <small>· JUST FOR FUN</small>' : finale ? 'THE FINALE' : `ROUND ${state.round} <small>· QUESTION ${Math.min(state.qInRound + 1, state.settings.questionsPerRound)} OF ${state.settings.questionsPerRound}</small>`}</div>
      <div class="jackpot-pill"><span>JACKPOT</span><b>${state.jackpot}</b></div>
    </div>`;
  }

  function wedgeLegend(wedges) {
    const counts = {};
    wedges.forEach((k) => { counts[k] = (counts[k] || 0) + 1; });
    return Object.entries(counts).filter(([k]) => k !== 'empty').map(([k, n]) => `
      <div class="legend-item" style="--wc:${W(k).color}"><b>${W(k).label}</b><span>${n}×</span><p>${esc(W(k).desc)}</p></div>`).join('');
  }

  function flames(level) {
    return level ? `<div class="flames l${level}">${'<i></i>'.repeat(level)}</div>` : '';
  }

  const winnersOf = (q) => state.teams.filter((t) => G.credit(q.results[t.id]) > 0).length;

  // ---- screens ----
  function view() {
    const s = state;
    switch (s.phase) {
      case 'lobby':
        return `<div class="center col">
          <div class="logo"><span class="l1">SPIN</span><span class="l2">&amp;</span><span class="l3">WIN</span><span class="l4">TRIVIA</span></div>
          <p class="sub pulse">Get your whiteboards ready…</p></div>`;
      case 'teams':
        return `<div class="col full">
          <h1 class="title">THE TEAMS</h1>
          <div class="team-grid n${s.teams.length}">${s.teams.map((t, i) => `
            <div class="team-tile pop" style="--tc:${t.color}; animation-delay:${i * 0.12}s">
              <h2>${esc(t.name)}</h2>
              <ul>${t.players.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
            </div>`).join('')}</div>
          ${s.order.length ? '' : ''}</div>`;
      case 'rules': {
        const i = s.rulesSlide || 0, r = G.RULES[i];
        const fill = (t) => t.replace('{secs}', s.settings.answerSeconds).replace('{rounds}', s.settings.rounds);
        return `<div class="col full center rules">
          <p class="sub rules-kicker">HOW TO PLAY · ${i + 1} / ${G.RULES.length}</p>
          <div class="rules-card pop" data-slide="${i}">
            <div class="rules-icon">${emoji(r.icon)}</div>
            <h1 class="title">${esc(r.title)}</h1>
            ${r.lines.map((l, j) => `<p class="rules-line rise" style="animation-delay:${0.3 + j * 0.25}s">${fill(l)}</p>`).join('')}
          </div>
          <div class="rules-dots">${G.RULES.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')}</div>
        </div>`;
      }
      case 'awards': {
        const a = s.awards, w = a.list[a.idx];
        const teams = w.teamIds.map(teamById).filter(Boolean);
        return `<div class="col full center">
          <p class="sub rules-kicker">AWARD ${a.idx + 1} OF ${a.list.length}</p>
          <div class="award pop" data-award="${a.idx}">
            <div class="award-icon">${emoji(w.icon)}</div>
            <h1 class="title">${esc(w.title)}</h1>
            ${w.player ? `<div class="award-player rise" style="animation-delay:.9s">${esc(w.player)}</div>` : ''}
            <div class="award-team rise" style="animation-delay:${w.player ? 1.2 : 0.9}s">${teams.map((t) => `<span style="color:${t.color}">${esc(t.name)}</span>`).join(' &amp; ')}</div>
            <div class="award-detail rise" style="animation-delay:1.5s">${esc(w.detail)}</div>
          </div>
        </div>`;
      }
      case 'round_intro':
        return `${topBar()}<div class="split">
          ${WHEEL}
          <div class="side">
            <h1 class="round-title">ROUND ${s.round}</h1>
            <p class="sub">${G.DRAFT_SLOTS} empty slots… time for the <b>WHEEL DRAFT!</b></p>
            <div class="legend">${wedgeLegend(s.wheel.wedges)}</div>
            ${s.round === 1 ? `<div class="order"><span>Choosing order:</span> ${s.order.map((id) => `<b style="color:${teamById(id).color}">${esc(teamById(id).name)}</b>`).join(' → ')}</div>` : ''}
          </div></div>${scoreStrip()}`;
      case 'draft': {
        const d = s.draft;
        const done = !s.wheel.wedges.includes('empty');
        const pickerId = done ? null : s.order[(s.round - 1 + d.pick) % (s.order.length || 1)];
        const p = pickerId && teamById(pickerId);
        return `${topBar()}<div class="split">
          ${WHEEL}
          <div class="side draft">
            <h1 class="round-title">WHEEL DRAFT</h1>
            ${done ? '<p class="sub">The wheel is set. Let\'s play!</p>' : `
            <p class="sub">Pick ${d.pick + 1} of ${G.DRAFT_SLOTS}</p>
            <h2 class="chooser" style="color:${p.color}">${esc(p.name)}, choose one</h2>
            <div class="draft-cards">${d.options.map((k, i) => `<div class="draft-card pop" style="--wc:${W(k).color}; color:${isDark(W(k).color) ? '#fff1d6' : '#2a1206'}; animation-delay:${i * 0.12}s"><b>${W(k).label}</b><p>${esc(W(k).desc)}</p></div>`).join('')}</div>`}
            <div class="draft-picks">${d.picks.map((x) => `<span style="--wc:${W(x.k).color}; --tc:${teamById(x.teamId).color}; color:${isDark(W(x.k).color) ? '#fff1d6' : '#2a1206'}">${W(x.k).label}</span>`).join('')}</div>
          </div></div>${scoreStrip(pickerId)}`;
      }
      case 'turn':
      case 'spinning': {
        const c = chooser();
        return `${topBar()}<div class="split">
          ${WHEEL}
          <div class="side">
            <p class="sub">Choosing this time</p>
            <h1 class="chooser" style="color:${c.color}">${esc(c.name)}</h1>
            <div id="wheel-result"></div>
            <p class="hint" id="wheel-hint">${s.phase === 'turn' ? 'Get ready to spin!' : s.wheel.stopAt ? '' : 'Shout <b>STOP!</b> when you are ready'}</p>
          </div></div>${scoreStrip(c.id)}`;
      }
      case 'categories': {
        const c = chooser();
        const m = s.current.modifier;
        return `${topBar()}<div class="col full">
          <div class="cat-head"><h1 style="color:${c.color}">${esc(c.name)}, pick a category</h1>
          <div class="mod-chip" style="${chip(m)}">${W(m).label}</div></div>
          <div class="cats">${s.offered.map((cat, i) => {
            const lvl = Math.min(s.heat[cat] || 0, s.settings.heatMaxLevel);
            if (m === 'blindpick') return `<div class="cat-tile blind heat${lvl} pop" style="animation-delay:${i * 0.15}s">${flames(lvl)}<div class="cat-name">CARD ${i + 1}</div><div class="cat-val">${lvl ? `+${G.heatBonus(lvl, s.settings)} HEAT` : '?'}</div></div>`;
            return `<div class="cat-tile heat${lvl} pop" style="animation-delay:${i * 0.15}s">
              ${flames(lvl)}
              <div class="cat-name">${esc(cat)}</div>
              <div class="cat-val">${lvl ? `+${G.heatBonus(lvl, s.settings)} HEAT` : 'FRESH'}</div>
            </div>`;
          }).join('')}</div></div>${scoreStrip(c.id)}`;
      }
      case 'question': {
        const q = s.current;
        const m = q.modifier;
        return `${topBar()}<div class="qscreen">
          <div class="qhead">
            <div class="qcat">${esc(q.category)}${q.heatLevel ? ` ${flames(q.heatLevel)}` : ''}</div>
            <div class="mod-chip" style="${chip(q.isFollowup ? 'followup' : m)}">${q.practice ? 'PRACTICE' : q.isFollowup ? 'FOLLOW-UP' : W(m).label}</div>
            <div class="qval">${q.practice ? 'NO POINTS' : m === 'jackpot' ? `${q.value} PTS + JACKPOT ${s.jackpot}` : `${q.value} PTS`}</div>
          </div>
          ${q.question.image ? `<div class="qtext shot"><div>${esc(q.question.question)}</div><img src="${shotUrl(q.question)}" alt=""></div>` : q.question.audio ? `<div class="qtext song"><div>${esc(q.question.question)}</div><div class="eq" id="eq">${'<i></i>'.repeat(9)}</div><div class="clip-note" id="clip-note"></div></div>` : `<div class="qtext">${esc(q.question.question)}</div>`}
          <div class="qfoot">
            <div class="mod-desc" style="--wc:${W(m).color}">${q.practice ? 'Warm-up! Write your answer on the whiteboard and hold it up when time runs out.' : q.isFollowup ? `Bonus question! Only <b>${q.eligibleIds.map((id) => esc(teamById(id).name)).join(', ')}</b> can score.` : esc(W(m).desc)}${m === 'doubledown' && q.ownerId ? ` <b>(${esc(teamById(q.ownerId).name)})</b>` : ''}${m === 'underdog' ? ` <b>(${q.underdogIds.map((id) => esc(teamById(id).name)).join(', ')})</b>` : ''}</div>
            <div class="timer-ring" id="timer"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="54" class="track"/><circle cx="60" cy="60" r="54" class="prog" id="timer-prog"/></svg><span id="timer-num"></span></div>
          </div>
          <div class="boards-up" id="boards-up">BOARDS UP!</div>
        </div>${scoreStrip()}`;
      }
      case 'reveal': {
        const q = s.current;
        return `${topBar()}<div class="col full">
          ${q.question.image ? `<img class="reveal-shot pop" src="${shotUrl(q.question)}" alt="">` : `<p class="sub">${esc(q.question.question)}</p>`}
          <div class="answer pop">${esc(q.question.answer)}${q.question.artist ? `<div class="artist">by ${esc(q.question.artist)}</div>` : ''}</div>
          ${q.mysteryAs ? `<div class="mystery-reveal pop" style="--wc:${W(q.mysteryAs).color}">MYSTERY WAS… <b>${W(q.mysteryAs).label}!</b></div>` : ''}
          ${q.jackpotPaid ? `<div class="jackpot-win pop">JACKPOT! ${new Set(s.teams.map((x) => G.credit(q.results[x.id])).filter((c) => c > 0)).size > 1 ? `${q.jackpotPaid} shared out` : `+${q.jackpotEach}${winnersOf(q) > 1 ? ' each' : ''}`}</div>` : ''}
          ${q.practice ? '<div class="followup-note pop">That was just practice. Round 1 is next!</div>' : ''}
          ${q.followupFor ? `<div class="followup-note pop">Follow-up question coming for ${q.followupFor.map((id) => esc(teamById(id).name)).join(', ')}!</div>` : ''}
          <div class="results">${s.teams.map((t, i) => {
            const cr = G.credit(q.results[t.id]);
            const ok = cr > 0;
            const out = q.eligibleIds && !q.eligibleIds.includes(t.id); // sat out a follow-up
            const r = q.results[t.id];
            const part = cr > 0 && cr < 1 ? `<small>${r.song ? 'SONG' : 'ARTIST'} ONLY</small>` : '';
            const d = q.deltas[t.id];
            const first = q.modifier === 'fastest' && q.firstTeamId === t.id;
            return `<div class="res-tile ${ok ? 'ok' : 'bad'} ${out ? 'out' : ''} flip" style="--tc:${t.color}; animation-delay:${0.6 + i * 0.25}s">
              <div class="res-name">${esc(t.name)}</div>
              <div class="res-mark">${out ? '–' : ok ? '✓' : '✗'}${part}${first ? '<small>FIRST!</small>' : ''}</div>
              ${q.practice ? '' : `<div class="res-delta ${d < 0 ? 'neg' : d > 0 ? 'pos' : ''}">${d ? fmt(d) : '0'}</div>
              <div class="res-total" data-count-from="${t.score - (d || 0)}" data-count-to="${t.score}" data-count-delay="${1200 + i * 250}">${t.score - (d || 0)}</div>`}
            </div>`;
          }).join('')}</div></div>`;
      }
      case 'scoreboard':
        return `${topBar()}${leaderboard(`END OF ROUND ${s.round}`, false, s.roundStart)}`;
      case 'faceoff_intro':
        return `<div class="col full">
          <h1 class="title big-glow">FACE-OFF!</h1>
          <p class="sub">${s.settings.faceoffQuestions} questions, one player from each team. Buzz in first and get it right to win <b>${s.settings.faceoffPoints}</b> points. Wrong? The next buzzer gets a go.</p>
          <div class="fo-join">
            <div class="fo-scan"><img src="/buzz-qr.svg" alt=""><b>Scan to get your buzzer</b><span>${esc(location.host)}/buzz</span></div>
            <div class="fo-seats ${s.teams.length > 4 ? 'compact' : ''}">${s.teams.map((t) => {
              const p = buzz.players[t.id];
              const who = s.faceoff.nominees[t.id] || (p && p.name);
              return `<div class="fo-seat ${p ? 'in' : ''}" data-team="${t.id}" style="--tc:${t.color}">
                <div class="fs-team">${esc(t.name)}</div><div class="fs-who">${who ? esc(who) : '???'}</div><div class="fs-ok">${p ? (p.online ? 'READY' : 'PHONE ASLEEP') : ''}</div></div>`;
            }).join('')}</div>
          </div>
          <div class="jackpot-note">Most correct answers also wins the <b>JACKPOT: ${s.jackpot}</b></div></div>`;
      case 'faceoff': {
        const f = s.faceoff;
        const o = G.buzzOrder(s, buzz);
        const now = o.current && teamById(o.current);
        const place = {};
        o.list.filter((b) => !b.locked).forEach((b, i) => { place[b.teamId] = i ? `${i + 1}${['', 'nd', 'rd'][i] || 'th'} +${(b.behind / 1000).toFixed(2)}s` : 'ANSWERING'; });
        return `<div class="fo">
          <div class="fo-top"><div class="fo-num">Question<b>${f.qNum}<small> / ${s.settings.faceoffQuestions}</small></b></div>
          ${now ? `<div class="fo-buzz on" style="--tc:${now.color}"><span>${esc(f.nominees[now.id] || now.name)}</span><div class="fo-clock" id="fo-clock"></div></div>`
            : `<div class="fo-buzz"><span>${f.locked.length >= s.teams.length ? 'Nobody got it!' : 'Buzz in!'}</span></div>`}<div class="jackpot-pill big"><span>JACKPOT</span><b>${s.jackpot}</b></div></div>
          <div class="fo-q" id="fo-q">${f.q ? esc(f.q.question) : 'Out of questions!'}</div>
          ${f.last && f.last.teamId ? `<div class="fo-last pop" style="--tc:${teamById(f.last.teamId).color}" data-at="${f.last.at}">✓ ${esc(f.last.answer)} <span>${esc(f.nominees[f.last.teamId] || teamById(f.last.teamId).name)}</span></div>` : f.last ? `<div class="fo-last skip pop">Skipped: ${esc(f.last.answer)}</div>` : '<div class="fo-last empty"></div>'}
          <div class="lineup">${s.teams.map((t) => `
            <div class="lineup-tile ${f.locked.includes(t.id) ? 'locked' : ''} ${o.current === t.id ? 'answering' : ''} ${f.last && f.last.teamId === t.id ? 'bump' : ''}" style="--tc:${t.color}">
              <div class="ln-player">${esc(f.nominees[t.id] || t.name)}</div>
              <div class="ln-count">${f.correct[t.id] || 0}</div>
              <div class="ln-team">${esc(t.name)} · ${t.score}</div>
              <div class="ln-place">${place[t.id] || ''}</div>
            </div>`).join('')}</div></div>`;
      }
      case 'faceoff_end': {
        const a = s.faceoff.award;
        return `<div class="col full center">
          <h1 class="title big-glow">FACE-OFF OVER!</h1>
          <div class="lineup">${s.teams.map((t) => `
            <div class="lineup-tile ${a.winners.includes(t.id) ? 'winner' : ''}" style="--tc:${t.color}">
              <div class="ln-player">${esc(s.faceoff.nominees[t.id] || t.name)}</div>
              <div class="ln-count">${s.faceoff.correct[t.id] || 0}</div>
              <div class="ln-team">${esc(t.name)}</div>
            </div>`).join('')}</div>
          ${a.winners.length ? `<div class="jackpot-win pop">JACKPOT ${a.pot} → ${a.winners.map((id) => esc(teamById(id).name)).join(' &amp; ')}${a.winners.length > 1 ? ` (+${a.each} each)` : ''}</div>` : ''}
          ${s.faceoff.last ? `<p class="sub">The last answer was <b>${esc(s.faceoff.last.answer)}</b></p>` : '<p class="sub pulse">Final scores coming up…</p>'}</div>`;
      }
      case 'tiebreak': {
        const tb = s.tiebreak;
        return `<div class="col full center">
          <h1 class="title big-glow">TIEBREAKER!</h1>
          <p class="sub">${tb.teamIds.map((id) => `<b style="color:${teamById(id).color}">${esc(teamById(id).name)}</b>`).join(' vs ')}: write down a number. Closest wins!</p>
          <div class="qtext small">${tb.q ? esc(tb.q.question) : 'Listen to the host…'}</div>
          ${tb.showAnswer && tb.q ? `<div class="answer pop">${esc(tb.q.answer)}</div>` : ''}</div>`;
      }
      case 'final': {
        const winners = s.final.winnerIds.map(teamById);
        return `<div class="col full center">
          <div class="confetti" id="confetti"></div>
          <p class="sub">The winner${winners.length > 1 ? 's are' : ' is'}…</p>
          <h1 class="winner pop" style="color:${winners[0].color}">${winners.map((w) => esc(w.name)).join(' &amp; ')}</h1>
          ${leaderboard('FINAL SCORES', true, s.roundStart)}</div>`;
      }
      default:
        return '';
    }
  }

  // from: {teamId: score} at the start of the round. With it, scores count up from
  // there and arrows show who moved up or down.
  function leaderboard(title, compact, from) {
    const list = G.standings(state.teams);
    const max = Math.max(1, ...list.map((t) => t.score));
    const before = from && state.teams.every((t) => t.id in from) ? from : null;
    // arrows only mean something if the teams weren't all level before
    const showMoves = before && new Set(Object.values(before)).size > 1;
    const oldPlace = showMoves ? G.places(before) : {};
    const newPlace = G.places(G.scoreMap(state.teams));
    return `<div class="board ${compact ? 'compact' : ''}">
      <h1 class="title">${title}</h1>
      ${list.map((t, i) => {
        const delay = (list.length - i) * 0.2;
        const start = before ? before[t.id] : t.score;
        const gain = t.score - start;
        const move = showMoves ? oldPlace[t.id] - newPlace[t.id] : 0;
        return `
        <div class="board-row slide" style="--tc:${t.color}; animation-delay:${delay}s">
          <span class="rank">${newPlace[t.id]}</span>
          <span class="move ${move > 0 ? 'up' : move < 0 ? 'down' : ''}" style="animation-delay:${delay + 1.8}s">${move > 0 ? `▲${move}` : move < 0 ? `▼${-move}` : showMoves ? '–' : ''}</span>
          <span class="bname">${esc(t.name)}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${Math.max(2, (Math.max(0, t.score) / max) * 100)}%"></span></span>
          ${before && gain ? `<span class="gain ${gain < 0 ? 'neg' : ''}" style="animation-delay:${delay + 0.6}s">${fmt(gain)}</span>` : ''}
          <span class="bscore" data-count-from="${start}" data-count-to="${t.score}" data-count-delay="${Math.round(delay * 1000) + 600}">${start}</span>
        </div>`;
      }).join('')}
    </div>`;
  }

  // Long questions and answers: shrink the big text (and the movie shot on the answer
  // screen) until everything fits, so nothing gets pushed off the bottom of the TV.
  const FIT = { '.qtext': 80, '.qtext.small': 70, '.qtext.shot': 46, '.answer': 120, '.fo-q': 80 };
  function fitScreen() {
    const texts = [].concat(...Object.entries(FIT).map(([sel, px]) => [...screenEl.querySelectorAll(sel)].map((el) => [el, px])));
    const shot = screenEl.querySelector('.reveal-shot');
    if (!texts.length) return;
    const last = screenEl.querySelector('.results, .strip, .lineup') || texts[texts.length - 1][0];
    // the score strip always sits on the bottom edge and has its own padding
    const bottom = last.matches('.strip') ? 1080 : 1066;
    const fits = () => last.offsetTop + last.offsetHeight <= bottom
      && texts.every(([el]) => (!el.matches('.qtext') || el.scrollHeight <= el.clientHeight + 2) && el.scrollWidth <= el.clientWidth + 2);
    for (let k = 1; k >= 0.4; k -= 0.05) {
      for (const [el, px] of texts) el.style.fontSize = k === 1 ? '' : Math.round(px * k) + 'px';
      if (shot) shot.style.height = k === 1 ? '' : Math.round(300 * k) + 'px';
      if (fits()) return;
    }
  }
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => { if (state) fitScreen(); });

  // numbers that roll from one value to another (scores on the reveal and scoreboard)
  function countUp(root) {
    root.querySelectorAll('[data-count-to]').forEach((el) => {
      const a = Number(el.dataset.countFrom), b = Number(el.dataset.countTo), wait = Number(el.dataset.countDelay) || 0;
      if (a === b) { el.textContent = b; return; }
      const dur = Math.min(1600, 500 + Math.abs(b - a) * 12);
      const t0 = performance.now() + wait;
      let lastShown = a, lastDraw = 0;
      const step = (now) => {
        if (!el.isConnected) return;
        const x = Math.max(0, Math.min(1, (now - t0) / dur));
        const v = Math.round(a + (b - a) * (1 - Math.pow(1 - x, 3)));
        // on a TV the number moves in bigger steps, as each change redraws the row
        if (v !== lastShown && (!LITE || x === 1 || now - lastDraw > 120)) {
          lastDraw = now;
          el.textContent = v; lastShown = v;
          if (x < 1 && Math.random() < 0.35) S.tick();
        }
        if (x < 1) requestAnimationFrame(step);
        else { el.textContent = b; el.classList.add('counted'); }
      };
      requestAnimationFrame(step);
    });
  }

  let overlayKey = '';
  function overlay() {
    overlayEl.classList.toggle('on-break', !!(state && state.paused));
    if (state && state.paused) {
      const key = 'break|' + JSON.stringify(state.teams.map((t) => [t.name, t.score])) + state.jackpot;
      if (overlayKey !== key) {
        overlayKey = key;
        const hasScores = state.teams.length && !['lobby', 'teams', 'rules'].includes(state.phase);
        overlayEl.innerHTML = `<div class="overlay-inner break">
          <div class="break-head">
            <h1 class="title big-glow">BREAK TIME</h1>
            <p class="sub">Grab a drink. We'll be right back!</p>
            ${hasScores ? `<div class="jackpot-pill big"><span>JACKPOT</span><b>${state.jackpot}</b></div>` : ''}
          </div>
          ${hasScores ? leaderboard('SCORES SO FAR', true) : ''}
        </div>`;
      }
      overlayEl.classList.add('show');
      return;
    }
    if (state && state.overlay === 'scores' && !['lobby', 'teams'].includes(state.phase)) {
      overlayKey = '';
      overlayEl.innerHTML = `<div class="overlay-inner">${leaderboard('SCOREBOARD')}</div>`;
      overlayEl.classList.add('show');
    } else {
      overlayKey = '';
      overlayEl.classList.remove('show');
      overlayEl.innerHTML = '';
    }
  }

  // ---- wheel ----
  const chip = (k) => `--wc:${W(k).color}; color:${isDark(W(k).color) ? '#fff1d6' : '#2a1206'}`;
  function isDark(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b < 150;
  }
  // The wheel is a picture (SVG) that gets turned with CSS. It is only redrawn when its
  // wedges change, which is far less work for a smart TV than painting it every frame.
  const at = (r, a) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`;
  function wheelSvg() {
    const wedges = state.wheel.wedges;
    const n = wedges.length;
    const w = (Math.PI * 2) / n;
    const R = 430;
    let out = `<circle r="${R + 14}" fill="#5a2a10" stroke="#8a3b12" stroke-width="8"/>`;
    wedges.forEach((k, i) => {
      // wedge i spans clockwise from the top
      const a0 = -Math.PI / 2 + i * w, a1 = a0 + w;
      const color = k === 'empty' ? '#7a4a2a' : W(k).color;
      out += `<path d="M0 0L${at(R, a0)}A${R} ${R} 0 0 1 ${at(R, a1)}z" fill="${color}" stroke="#fff1d6" stroke-width="5"/>`;
      // drafted wedges get a band in the colour of the team that picked them
      const owner = (state.wheel.owners || [])[i];
      const ot = owner && teamById(owner);
      if (ot && k !== 'empty') out += `<path d="M${at(R - 9, a0 + 0.02)}A${R - 9} ${R - 9} 0 0 1 ${at(R - 9, a1 - 0.02)}" fill="none" stroke="${ot.color}" stroke-width="18"/>`;
      out += `<text transform="rotate(${((a0 + w / 2) * 180 / Math.PI).toFixed(2)})" x="${R - 34}" dy=".35em" text-anchor="end" font-size="${n > 9 ? 40 : 46}" fill="${isDark(color) ? '#fff1d6' : '#2a1206'}">${esc(W(k).short)}</text>`;
    });
    for (let i = 0; i < n * 3; i++) {
      const [x, y] = at(R + 1, (i / (n * 3)) * Math.PI * 2).split(' ');
      out += `<circle cx="${x}" cy="${y}" r="7" fill="${i % 2 ? '#fff1d6' : '#ffc93c'}"/>`;
    }
    return `<svg viewBox="-450 -450 900 900" width="820" height="820">${out}</svg>`;
  }
  const WHEEL = `<div class="wheel-wrap"><div class="wheel-shadow"></div><div id="wheel"></div><div class="wheel-hub">Spin</div>
    <svg class="pointer" viewBox="0 0 80 106" width="80" height="106"><path d="M0 6H80V61L40 106L0 61z" fill="#5a2a10"/><path d="M0 0H80V55L40 100L0 55z" fill="#e8432e"/></svg></div>`;
  function drawWheel(angle) {
    const el = document.getElementById('wheel');
    if (!el) return;
    if (el.wheelState !== state) {
      const key = JSON.stringify([state.wheel.wedges, state.wheel.owners, state.teams.map((t) => t.color)]);
      if (el.wheelKey !== key) { el.innerHTML = wheelSvg(); el.wheelKey = key; }
      el.wheelState = state;
    }
    const turn = `rotate(${(angle % 360).toFixed(3)}deg)`;
    if (el.wheelTurn !== turn) { el.style.transform = turn; el.wheelTurn = turn; }
  }

  function wheelFrame(t) {
    if (!state || !['turn', 'spinning', 'round_intro', 'draft'].includes(state.phase)) return;
    const wheel = state.wheel;
    let angle;
    if (state.phase === 'round_intro' || state.phase === 'draft') angle = LITE ? 0 : (t / 40) % 360; // slow showcase spin
    else angle = G.wheelAngle(wheel, net.now());
    drawWheel(angle);

    if (state.phase === 'spinning' && wheel.startedAt) {
      const idx = G.wedgeUnderPointer(angle, wheel.wedges.length);
      if (lastWedgeIdx !== null && idx !== lastWedgeIdx) S.tick();
      lastWedgeIdx = idx;
      const key = `${wheel.spinId}|${wheel.stopAt}`;
      if (G.wheelLanded(wheel, net.now()) && landedKey !== key) {
        landedKey = key;
        showWheelResult(true);
      }
    }
  }

  function showWheelResult(withSound) {
    const el = document.getElementById('wheel-result');
    if (!el || !state.current) return;
    const k = state.current.modifier;
    const own = state.current.ownerId && k === 'doubledown' ? `<p>Drafted by <b style="color:${teamById(state.current.ownerId).color}">${esc(teamById(state.current.ownerId).name)}</b></p>` : '';
    el.innerHTML = `<div class="wheel-result pop" style="--wc:${W(k).color}; --wt:${isDark(W(k).color) ? '#fff1d6' : W(k).color}"><b>${W(k).label}</b><p>${esc(W(k).desc)}</p>${own}${k === 'jackpot' ? `<div class="pot-big">${state.jackpot}</div>` : ''}</div>`;
    const hint = document.getElementById('wheel-hint');
    if (hint) hint.innerHTML = 'Now choose your category…';
    if (withSound) {
      if (k === 'jackpot') S.jackpot();
      else if (k === 'wronglose') S.danger();
      else S.bigReveal();
      if (!LITE) document.body.classList.add('flash');
      setTimeout(() => document.body.classList.remove('flash'), 600);
    }
  }

  // ---- ticking clock ----
  // Ticks start once `rem` drops under `window` ms, one per second at first,
  // speeding up to about four per second at the end.
  function clockTicks(rem, window) {
    const now = performance.now();
    if (rem <= 0 || rem > window) { nextTickAt = 0; return; }
    if (now < nextTickAt) return;
    const f = rem / window; // 1 at the start, 0 at the end
    S.clock(tickAlt = !tickAlt);
    nextTickAt = now + 230 + 770 * f;
  }

  // a time bomb ticks steadily the whole way, so nobody can tell when it will blow
  function bombTicks(rem) {
    const now = performance.now();
    if (rem <= 0) { nextTickAt = 0; return; }
    if (now < nextTickAt) return;
    S.clock(tickAlt = !tickAlt);
    nextTickAt = now + 600;
  }

  // ---- timers ----
  function timers() {
    if (!state) return;
    if (state.phase === 'question' && state.timer) {
      const t = state.timer;
      const rem = Math.min(t.total, t.pausedRemaining != null ? t.pausedRemaining : Math.max(0, t.endsAt - net.now()));
      clipUi();
      const sec = Math.ceil(rem / 1000);
      const num = document.getElementById('timer-num');
      const prog = document.getElementById('timer-prog');
      const ring = document.getElementById('timer');
      const label = String(t.waitingClip ? '♪' : t.bomb ? (rem > 0 ? '💣' : '💥') : sec);
      if (num && num.dataset.label !== label) {
        num.dataset.label = label;
        if (t.bomb && !t.waitingClip) num.innerHTML = emoji(label); else num.textContent = label;
      }
      if (ring) ring.classList.toggle('bomb', !!t.bomb);
      if (prog) {
        const C = 2 * Math.PI * 54;
        if (!prog.style.strokeDasharray) prog.style.strokeDasharray = C;
        // on a TV the ring moves once a second instead of on every frame
        const left = LITE ? Math.min(1, sec * 1000 / t.total) : rem / t.total;
        const off = String(t.bomb ? 0 : (C * (1 - left)).toFixed(1));
        if (prog.style.strokeDashoffset !== off) prog.style.strokeDashoffset = off;
      }
      if (ring) ring.classList.toggle('urgent', sec <= 5 && sec > 0);
      if (ring) ring.classList.toggle('paused', t.pausedRemaining != null);
      const bu = document.getElementById('boards-up');
      if (bu) bu.classList.toggle('show', rem <= 0);
      // last 10 seconds: clock ticks that speed up
      if (t.pausedRemaining == null && !t.waitingClip && !state.paused) {
        if (t.bomb) { if (rem < t.total) bombTicks(rem); } else clockTicks(rem, 10000);
      }
      if (sec !== lastBeepSecond) {
        if (lastBeepSecond !== null && lastBeepSecond > 0 && sec === 0) (t.early ? S.allDone : t.bomb ? S.boom : S.buzzer)();
        lastBeepSecond = sec;
      }
    }
    if (state.phase === 'faceoff') {
      const o = G.buzzOrder(state, buzz);
      const total = state.settings.faceoffAnswerSeconds * 1000;
      // nobody answering: no clock
      const rem = o.current ? Math.min(total, Math.max(0, o.since + total - net.now())) : 0;
      const sec = o.current ? Math.ceil(rem / 1000) : null;
      const el = document.getElementById('fo-clock');
      if (el) {
        const label = String(sec);
        if (el.textContent !== label) el.textContent = label;
        el.classList.toggle('urgent', sec <= 2);
      }
      if (!state.paused) clockTicks(rem, total);
      if (sec !== lastFoSecond) {
        if (lastFoSecond !== null && lastFoSecond > 0 && sec === 0 && !state.paused) S.buzzer();
        lastFoSecond = sec;
      }
    }
  }

  function loop(t) {
    // never let one bad frame stop the animation loop
    try { wheelFrame(t); timers(); } catch (e) { console.error(e); }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---- confetti ----
  function confetti() {
    const box = document.getElementById('confetti');
    if (!box) return;
    const colors = ['#ff7a1a', '#3cc4b8', '#ffc93c', '#e8432e', '#fff1d6', '#8fd14f'];
    let html = '';
    for (let i = 0; i < (LITE ? 0 : 160); i++) {
      html += `<i style="left:${Math.random() * 100}%;background:${colors[i % colors.length]};animation-delay:${Math.random() * 3}s;animation-duration:${3 + Math.random() * 3}s;transform:rotate(${Math.random() * 360}deg)"></i>`;
    }
    box.innerHTML = html;
  }

  // ---- Name That Song clips ----
  function clipUi() {
    const q = state.current && state.current.question;
    const eq = document.getElementById('eq');
    const note = document.getElementById('clip-note');
    if (!q || !q.audio || !eq) return;
    const playing = !!(song && song.playing);
    eq.classList.toggle('on', playing);
    const txt = !state.current.clip ? 'Get ready to listen…' : playing ? 'Listen!' : 'Write your answer!';
    if (note && note.textContent !== txt) note.textContent = txt;
  }
  // The clip is downloaded and decoded as soon as its question is on screen, then played
  // from memory, so a slow connection or a busy TV can't chop it up.
  // song: { id, playing, done, pos, player } for the clip in use
  let song = null;
  const clipUrl = (q) => '/audio/' + encodeURIComponent(q.audio);
  function stopSong() {
    if (song && song.playing) { song.pos = song.player.stop(); song.playing = false; }
  }
  function startSong(s, from) {
    const url = s.url;
    s.pos = from;
    s.wanted = true;
    S.loadClip(url).then((player) => {
      if (song !== s || !s.wanted || s.playing) return; // moved on or paused while loading
      s.player = player;
      s.playing = true;
      player.play(s.pos, () => { s.playing = false; s.done = true; });
    });
  }
  function playClip(before) {
    const s = state;
    const c = s && s.phase === 'question' && s.current;
    const q = c && c.question;
    if (q && q.audio) S.loadClip(clipUrl(q));
    // no clip playing now (moved on, or the question was swapped): stop the old one
    if (!q || !q.audio || !c.clip) { stopSong(); song = null; return; }
    if (s.paused) { stopSong(); if (song) song.wanted = false; return; }
    const id = `${q.id}|${c.clip.playId}`;
    if (song && song.id === id) {
      if (!song.wanted && !song.done) startSong(song, song.pos); // a break ended: carry on
      return;
    }
    stopSong();
    const late = (net.now() - c.clip.startedAt) / 1000;
    song = { id, url: clipUrl(q), playing: false, done: false, pos: 0, player: null, wanted: false };
    // Always play the whole clip. Only a TV page opened (or reconnected) halfway through joins in the middle.
    const joining = !before || late > 8;
    if (joining && late > q.duration) { song.done = song.wanted = true; return; }
    startSong(song, joining ? Math.max(0, late) : 0);
  }

  // ---- render + sound cues on state changes ----
  function keyFor(s) {
    // re-render the screen only when something visible changed
    const copy = Object.assign({}, s);
    delete copy.version;
    delete copy.at;
    delete copy.test; // holds the real game while the host tests
    if (copy.timer) copy.timer = Object.assign({}, copy.timer, { endsAt: 0, pausedRemaining: copy.timer.pausedRemaining == null ? null : 1 });
    if (copy.current) copy.current = Object.assign({}, copy.current, { results: s.phase === 'reveal' ? s.current.results : null, firstTeamId: s.phase === 'reveal' ? s.current.firstTeamId : null, clip: null });
    copy.overlay = null;
    copy.paused = null;
    if (s.phase === 'faceoff_intro') copy.buzz = buzz.players;
    if (s.phase === 'faceoff') copy.buzz = G.buzzOrder(s, buzz).list;
    return JSON.stringify(copy);
  }

  function apply(next) {
    prev = state;
    state = next;
    if (!state) { screenEl.innerHTML = view.call(null) || ''; return; }
    setMode(state.settings && state.settings.tvMode);
    const key = keyFor(state);
    if (key !== renderedKey) {
      let html;
      try { html = view(); } catch (e) { console.error('render failed', e); html = null; }
      // if drawing failed, keep the key unset so the next update tries again
      renderedKey = html == null ? '' : key;
      screenEl.className = 'phase-' + state.phase + (state.test ? ' testing' : '');
      if (html != null) { screenEl.innerHTML = html; fitScreen(); countUp(screenEl); }
      if (state.phase === 'final') confetti();
      if (state.phase === 'spinning' && G.wheelLanded(state.wheel, net.now())) {
        landedKey = `${state.wheel.spinId}|${state.wheel.stopAt}`;
        showWheelResult(false);
      }
    }
    for (const f of [overlay, () => cues(prev, state), () => playClip(prev)]) {
      try { f(); } catch (e) { console.error(e); }
    }
  }

  function cues(a, b) {
    if (!a) return;
    if (a.phase !== b.phase) {
      switch (b.phase) {
        case 'teams': S.whoosh(); break;
        case 'round_intro': S.fanfare(); break;
        case 'draft': S.bigReveal(); break;
        case 'categories': S.whoosh(); break;
        case 'question': S.reveal(); lastBeepSecond = null; break;
        case 'reveal':
          if (b.current.mysteryAs) { S.drumroll(1.4); setTimeout(() => (b.current.jackpotPaid ? S.jackpot() : S.bigReveal()), 1500); }
          else { S.drumroll(0.5); setTimeout(() => (b.current.jackpotPaid ? S.jackpot() : S.correct()), 600); }
          break;
        case 'scoreboard': S.fanfare(); break;
        case 'faceoff_intro': S.bigReveal(); break;
        case 'faceoff': S.reveal(); lastFoSecond = null; break;
        case 'faceoff_end': if (b.faceoff.award && b.faceoff.award.winners.length) setTimeout(S.jackpot, 400); break;
        case 'tiebreak': S.danger(); break;
        case 'final': S.drumroll(1.5); setTimeout(S.fanfare, 1500); break;
        case 'rules': S.fanfare(); break;
        case 'awards': S.drumroll(0.8); setTimeout(S.bigReveal, 800); break;
      }
    }
    if (b.phase === 'awards' && a.phase === 'awards' && b.awards.idx !== a.awards.idx) { S.drumroll(0.8); setTimeout(S.bigReveal, 800); }
    if (!a.paused && b.paused) S.fanfare();
    if (a.paused && !b.paused) S.whoosh();
    if (b.phase === 'spinning' && a.phase === 'spinning' && !a.wheel.stopAt && b.wheel.stopAt) { /* slowing */ }
    if (b.phase === 'spinning' && (a.phase !== 'spinning' || a.wheel.spinId !== b.wheel.spinId)) { S.whoosh(); lastWedgeIdx = null; }
    if (b.phase === 'faceoff' && a.phase === 'faceoff') {
      if ((b.faceoff.last && b.faceoff.last.at) !== (a.faceoff.last && a.faceoff.last.at)) {
        if (b.faceoff.last && b.faceoff.last.teamId) S.correct(); else if (b.faceoff.last) S.whoosh();
      }
      if (b.faceoff.locked.length > a.faceoff.locked.length) S.wrong();
    }
    if (b.phase === 'draft' && a.phase === 'draft' && b.draft.picks.length > a.draft.picks.length) S.reveal();
    if (b.phase === 'tiebreak' && a.phase === 'tiebreak' && b.tiebreak.showAnswer && !a.tiebreak.showAnswer) S.reveal();
    if (a.overlay !== b.overlay && b.overlay) S.whoosh();
  }

  // ---- connection ----
  const net = new Net({
    role: 'tv',
    onWelcome(msg) { if (msg.state) apply(msg.state); else idle(); },
    onState(s) { apply(s); },
    onOther(msg) {
      if (msg.type === 'buzzers') {
        const answering = () => !!state && G.buzzOrder(state, buzz).current;
        const before = answering();
        buzz = msg;
        if (!state) return;
        apply(state);
        if (!before && answering()) {
          if (flashed !== buzz.key) S.buzz();
          flashed = null;
        }
      } else if (msg.type === 'first_buzz') {
        // react at once; who it was follows as soon as the order is certain
        const box = state && !state.paused && msg.key === G.faceoffKey(state) && screenEl.querySelector('.fo-buzz');
        if (!box) return;
        flashed = msg.key;
        S.buzz();
        box.classList.add('hit');
        box.innerHTML = '<span>BUZZ!</span>';
      } else if (msg.type === 'test_buzz') {
        // a player trying out their buzzer before the start
        const el = state && state.phase === 'faceoff_intro' && !state.paused && screenEl.querySelector(`[data-team="${msg.teamId}"]`);
        if (!el) return;
        S.buzz();
        el.classList.add('hit');
        setTimeout(() => el.classList.remove('hit'), 350);
      }
    },
    onFx(name) { if (S[name]) S[name](); },
    onStatus(s) {
      statusEl.className = 'status ' + s;
      statusEl.textContent = s === 'connected' ? '' : s === 'connecting' ? 'Connecting…' : 'Reconnecting…';
    },
  });

  function idle() {
    if (state) return;
    screenEl.className = 'phase-lobby';
    screenEl.innerHTML = `<div class="center col">
      <div class="logo"><span class="l1">SPIN</span><span class="l2">&amp;</span><span class="l3">WIN</span><span class="l4">TRIVIA</span></div>
      <p class="sub pulse">Waiting for the host…</p></div>`;
  }
  idle();
})();
