// A player's phone: join a team, then one big buzzer for the face-off.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS_ME = 'swt_player';

  function load() { try { return JSON.parse(localStorage.getItem(LS_ME)) || {}; } catch (e) { return {}; } }
  function save() { try { localStorage.setItem(LS_ME, JSON.stringify(me)); } catch (e) {} }
  // me: { pid, name, seat: { gameId, teamId } }. The seat lets this phone take its team
  // back by itself if the server restarted.
  const me = load();
  if (!me.pid) { me.pid = Math.random().toString(36).slice(2) + Date.now().toString(36); save(); }

  let view = null;
  let press = null; // { key, at }: kept until the next question, so it can be sent again
  let connected = false;
  // Hammering the button to catch the moment it opens doesn't pay: a tap while it is
  // still closed freezes it, and every tap while frozen starts the freeze again.
  const FREEZE_MS = 1500;
  let frozen = null; // { key, until }
  const isFrozen = (v) => !!frozen && frozen.key === v.key && net.now() < frozen.until;
  let testedAt = 0;
  let taking = false; // asked for our old team back

  const nameBox = $('name');
  nameBox.value = me.name || '';

  function hint(text, bad) {
    $('hint').textContent = text;
    $('hint').className = bad ? 'bad' : '';
  }

  function sendPress() {
    if (press && view && view.key === press.key && !view.place && !view.locked) net.send({ type: 'buzz', key: press.key, at: press.at });
  }

  // what the big button says: [class, big text, small text]
  function face() {
    const v = view;
    if (v.paused) return ['off', 'Break time', 'Back soon'];
    if (v.phase === 'faceoff_intro') return ['live', 'TEST', 'Try your buzzer. The TV will light up'];
    if (v.phase !== 'faceoff') {
      if (['faceoff_end', 'awards', 'tiebreak', 'final'].indexOf(v.phase) >= 0) return ['off', 'All done!', `You got ${v.correct || 0} right`];
      return ['off', "You're in!", 'Your buzzer switches on for the face-off'];
    }
    if (!v.key) return ['off', 'Wait…', ''];
    if (v.locked) return ['off', "You're out", 'Back in for the next question'];
    if (v.place === 1) return ['first', 'ANSWER!', "Say it out loud, it's your turn"];
    if (v.place) return ['line', `${v.place}${['', '', 'nd', 'rd'][v.place] || 'th'} in line`, 'Get your answer ready'];
    if (press && press.key === v.key) return ['line', 'Buzzed!', 'Checking who was first…'];
    if (isFrozen(v)) return ['off frozen', 'Too early!', 'Stop tapping to unlock your buzzer'];
    if (net.now() < v.openAt) return ['off', 'Get ready…', ''];
    return ['live', 'BUZZ!', `Question ${v.num}`];
  }

  function draw() {
    const v = view;
    if (!v) return;
    const seated = !!v.you;
    $('play').hidden = !seated;
    $('join').hidden = seated || !v.teams.length;
    $('wait').hidden = seated || !!v.teams.length;
    if (!seated) {
      $('teams').innerHTML = v.teams.map((t) => `<button data-team="${esc(t.id)}" style="--tc:${esc(t.color)}" ${t.taken ? 'disabled' : ''}>
        <span>${esc(t.name)}</span>${t.player ? `<small>${esc(t.player)}${t.taken ? '' : ' (phone asleep)'}</small>` : ''}</button>`).join('');
      return;
    }
    const team = v.teams.filter((t) => t.id === v.you.teamId)[0] || {};
    $('play').style.setProperty('--tc', team.color || '');
    $('my-name').textContent = v.you.name;
    $('my-team').textContent = team.name || '';
    $('change').hidden = v.phase === 'faceoff';
    $('note').textContent = v.phase === 'faceoff' ? `${v.correct || 0} right so far` : 'Keep this page open and your screen on';
    drawButton();
  }
  function drawButton() {
    if (!view || !view.you) return;
    const f = face();
    const cls = f[0] + ($('buzzer').classList.contains('hit') ? ' hit' : '');
    if ($('buzzer').className !== cls) $('buzzer').className = cls;
    if ($('big').textContent !== f[1]) $('big').textContent = f[1];
    if ($('small').textContent !== f[2]) $('small').textContent = f[2];
  }
  setInterval(drawButton, 100); // the buzzer opens by the clock

  function onPress(e) {
    const at = net.now(); // before anything else: this is the time that counts
    e.preventDefault();
    keepAwake();
    if (!view || !view.you) return;
    const v = view;
    const canBuzz = v.phase === 'faceoff' && v.key && !v.paused && !v.locked && !v.place && !(press && press.key === v.key);
    if (canBuzz && (at < v.openAt || isFrozen(v))) {
      frozen = { key: v.key, until: at + FREEZE_MS };
      drawButton();
      return;
    }
    if (face()[0] !== 'live') return;
    if (view.phase === 'faceoff') {
      press = { key: view.key, at };
      sendPress();
      drawButton();
    } else {
      if (Date.now() - testedAt < 2000) return;
      testedAt = Date.now();
      net.send({ type: 'test_buzz' });
      $('buzzer').classList.add('hit');
      setTimeout(() => $('buzzer').classList.remove('hit'), 200);
    }
    if (navigator.vibrate) navigator.vibrate(60);
  }
  // touchstart fires the moment the finger lands; a click waits for it to lift
  $('buzzer').addEventListener('touchstart', onPress, { passive: false });
  $('buzzer').addEventListener('mousedown', onPress);
  $('buzzer').addEventListener('keydown', (e) => { if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) onPress(e); });

  $('teams').addEventListener('click', (e) => {
    const b = e.target.closest('[data-team]');
    if (!b) return;
    const name = nameBox.value.trim();
    if (!name) { hint('Type your name first', true); nameBox.focus(); return; }
    me.name = name;
    save();
    nameBox.blur();
    keepAwake();
    if (!net.send({ type: 'join', teamId: b.dataset.team, name })) hint('No connection yet. Try again in a moment', true);
  });
  $('change').addEventListener('click', () => { me.seat = null; save(); net.send({ type: 'leave' }); });

  // keep the phone from locking while the buzzer is up
  let lock = null;
  function keepAwake() {
    if (!navigator.wakeLock || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    navigator.wakeLock.request('screen').then((l) => { lock = l; }, () => {});
  }
  document.addEventListener('click', keepAwake);
  document.addEventListener('visibilitychange', () => {
    const awake = document.visibilityState === 'visible';
    net.send({ type: 'awake', awake });
    if (awake) keepAwake();
  });

  const net = new window.Net({
    role: 'player',
    pid: me.pid,
    onStatus(s) {
      connected = s === 'connected';
      if (connected) taking = false;
      $('status').textContent = connected ? '' : 'Reconnecting…';
      $('status').className = connected ? '' : 'show';
    },
    onOther(msg) {
      if (msg.type === 'refused') {
        me.seat = null; save();
        hint(msg.reason === 'taken' ? 'That team already has a player. Pick yours' : msg.reason === 'name' ? 'Type your name first' : 'Tap your team', true);
        return;
      }
      if (msg.type !== 'view') return;
      view = msg;
      if (press && view.key && press.key !== view.key) press = null; // no key: the game is still coming back
      if (view.you) {
        taking = false;
        hint('Then tap your team');
        if (!me.seat || me.seat.gameId !== view.gameId || me.seat.teamId !== view.you.teamId) { me.seat = { gameId: view.gameId, teamId: view.you.teamId }; save(); }
      } else if (view.removed) {
        me.seat = null; save();
        hint('The host took you off that team. Tap your team to join again', true);
      } else if (me.seat && me.seat.gameId === view.gameId && view.teams.length && !taking) {
        taking = true;
        net.send({ type: 'join', teamId: me.seat.teamId, name: me.name, auto: true });
      }
      sendPress();
      draw();
    },
  });
  $('wait').hidden = false;
})();
