// Face-off buzzers: which phone plays for which team, and who pressed first.
// Players' phones only ever get what forPlayer() returns: never a question or an answer.
const Game = require('../public/js/game.js');

const WAIT_MAX = 350; // never hold a buzz back longer than this for presses still on their way
const WAIT_SPARE = 30; // on top of a phone's own delay, for small hiccups
const NAME_MAX = 20;

class Buzzers {
  // onFirst(key): somebody buzzed; the names follow through onChange once the order is known
  constructor({ onChange, onFirst = () => {}, now = Date.now, later = setTimeout }) {
    this.onChange = onChange;
    this.onFirst = onFirst;
    this.now = now;
    this.later = later;
    this.state = null;
    this.seats = {}; // teamId -> { pid, name, link, awake }; link is the phone's connection, or null
    this.links = new Map(); // pid -> newest connection
    this.removed = new Set(); // pids the host took off a team: they must pick again themselves
    this.order = new Map(); // question key -> [{ teamId, at, seen }], final order
    this.waiting = null; // { key, list, timer, since } while presses may still be arriving
  }

  // the host sent a new game state
  setState(state) {
    if (!this.state || this.state.gameId !== state.gameId) {
      if (this.state) { this.seats = {}; this.removed.clear(); }
      this.order.clear();
    }
    this.state = state;
    for (const id of Object.keys(this.seats)) if (!this.team(id)) delete this.seats[id];
    this.onChange();
  }

  team(id) { return this.state && Array.isArray(this.state.teams) ? this.state.teams.find((t) => t.id === id) : null; }
  teamsReady() { return !!this.state && !['lobby', 'teams'].includes(this.state.phase); }
  teamOf(pid) { return Object.keys(this.seats).find((id) => this.seats[id].pid === pid) || null; }
  online(seat) { return !!seat.link && seat.awake; }

  connect(pid, link) {
    this.links.set(pid, link);
    const seat = this.seats[this.teamOf(pid)];
    if (seat) { seat.link = link; seat.awake = true; this.onChange(); }
  }
  disconnect(pid, link) {
    if (this.links.get(pid) !== link) return; // already back on a newer connection
    this.links.delete(pid);
    const seat = this.seats[this.teamOf(pid)];
    if (seat) { seat.link = null; this.onChange(); }
  }
  setAwake(pid, link, awake) {
    const seat = this.seats[this.teamOf(pid)];
    if (!seat || seat.link !== link || seat.awake === awake) return;
    seat.awake = awake;
    this.onChange();
  }

  // Returns why not, or null when the phone is in. `auto` means the phone is taking back
  // the team it had (after a server restart), not the player choosing one.
  join(pid, link, { teamId, name, auto }) {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    if (!name) return 'name';
    if (!this.teamsReady() || !this.team(teamId)) return 'team';
    if (auto && this.removed.has(pid)) return 'removed';
    const seat = this.seats[teamId];
    // a phone that is asleep or gone can be replaced, but only by a player choosing to
    if (seat && seat.pid !== pid && (auto || this.online(seat))) return 'taken';
    const old = this.teamOf(pid);
    if (old) delete this.seats[old];
    this.removed.delete(pid);
    this.seats[teamId] = { pid, name, link, awake: true };
    this.onChange();
    return null;
  }
  leave(pid) {
    const id = this.teamOf(pid);
    if (!id) return;
    delete this.seats[id];
    this.onChange();
  }
  remove(teamId) {
    const seat = this.seats[teamId];
    if (!seat) return;
    this.removed.add(seat.pid);
    delete this.seats[teamId];
    this.onChange();
  }

  // `at` is when the phone was pressed, in server time as worked out by the phone.
  press(pid, { key, at }) {
    this.pressFor(this.teamOf(pid), { key, at });
  }
  // a pretend buzz from the host remote: test mode only, for teams without a phone
  pretend(teamId) {
    if (!this.state || !this.state.test || !this.team(teamId) || this.seats[teamId]) return;
    this.pressFor(teamId, { key: Game.faceoffKey(this.state), at: this.now() });
  }
  pressFor(teamId, { key, at }) {
    const s = this.state;
    if (!teamId || !key || key !== Game.faceoffKey(s) || s.paused || s.faceoff.locked.includes(teamId)) return;
    const now = this.now();
    const openAt = Math.min(s.faceoff.openAt || 0, now);
    if (!Number.isFinite(at) || at > now) at = now;
    if (at < openAt) return;
    const done = this.order.get(key) || [];
    if (this.waiting && this.waiting.key !== key) this.settle();
    if (done.concat(this.waiting ? this.waiting.list : []).some((b) => b.teamId === teamId)) return;
    const isFirst = !this.waiting && done.every((b) => s.faceoff.locked.includes(b.teamId));
    if (!this.waiting) this.waiting = { key, list: [], timer: null, since: now };
    this.waiting.list.push({ teamId, at });
    const wait = this.waitFor(done);
    if (wait <= 0) return this.settle();
    clearTimeout(this.waiting.timer);
    this.waiting.timer = this.later(() => this.settle(), wait);
    if (isFirst) this.onFirst(key);
  }
  // How much longer another phone's press could still turn out to be the earliest. A press
  // made before the earliest one we have gets here within that phone's own delay.
  waitFor(done) {
    const w = this.waiting, now = this.now();
    const first = Math.min(...w.list.map((b) => b.at));
    const buzzed = done.concat(w.list).map((b) => b.teamId);
    let until = 0;
    for (const [id, seat] of Object.entries(this.seats)) {
      if (!this.online(seat) || buzzed.includes(id) || this.state.faceoff.locked.includes(id)) continue;
      const rtt = seat.link.rtt; // slowest recent round trip; most of it may be the way here
      until = Math.max(until, Number.isFinite(rtt) ? first + rtt * 0.75 + WAIT_SPARE : Infinity);
    }
    return Math.min(until, w.since + WAIT_MAX) - now;
  }
  settle() {
    const w = this.waiting;
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting = null;
    const seen = this.now();
    w.list.sort((a, b) => a.at - b.at);
    // nobody jumps ahead of an order the room has already seen
    this.order.set(w.key, (this.order.get(w.key) || []).concat(w.list.map((b) => ({ ...b, seen }))));
    this.onChange();
  }

  // trying a buzzer before the start: at most one every 2 seconds per team
  testPress(pid) {
    const teamId = this.teamOf(pid);
    if (!teamId || this.state.phase !== 'faceoff_intro' || this.state.paused) return null;
    const now = this.now(), seat = this.seats[teamId];
    if (seat.testedAt && now - seat.testedAt < 1900) return null;
    seat.testedAt = now;
    return teamId;
  }

  // for the TV and the host remote
  forScreens() {
    const key = Game.faceoffKey(this.state);
    const players = {};
    for (const [id, seat] of Object.entries(this.seats)) players[id] = { name: seat.name, online: this.online(seat) };
    return { type: 'buzzers', key, list: this.order.get(key) || [], players };
  }

  // for one player's phone
  forPlayer(pid) {
    const s = this.state;
    const ready = this.teamsReady();
    const mine = this.teamOf(pid);
    const out = {
      type: 'view',
      gameId: s ? s.gameId : null,
      phase: ready ? s.phase : 'waiting',
      paused: !!(s && s.paused),
      teams: ready ? s.teams.map((t) => {
        const seat = this.seats[t.id];
        return { id: t.id, name: t.name, color: t.color, player: seat ? seat.name : null, taken: !!seat && this.online(seat) };
      }) : [],
      you: mine ? { teamId: mine, name: this.seats[mine].name } : null,
      removed: this.removed.has(pid),
    };
    const key = Game.faceoffKey(s);
    if (key && mine) {
      const o = Game.buzzOrder(s, this.forScreens());
      const left = o.list.filter((b) => !b.locked).map((b) => b.teamId);
      Object.assign(out, {
        key,
        num: s.faceoff.qNum || 1,
        openAt: s.faceoff.openAt || 0,
        locked: s.faceoff.locked.includes(mine),
        place: left.indexOf(mine) + 1, // 1 = answering now, 0 = hasn't buzzed
      });
    }
    if (mine && s.faceoff && s.faceoff.correct) out.correct = s.faceoff.correct[mine] || 0;
    return out;
  }
}

module.exports = { Buzzers };
