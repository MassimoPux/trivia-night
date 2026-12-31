const { test } = require('node:test');
const assert = require('node:assert');
const G = require('../public/js/game.js');
const { Buzzers } = require('../lib/buzzers');

const teams = ['t1', 't2', 't3'].map((id) => ({ id, name: 'Team ' + id, color: '#fff', players: [], score: 0 }));
const game = (fo = {}, over = {}) => ({
  gameId: 'g1', phase: 'faceoff', teams, paused: null,
  faceoff: { nominees: {}, correct: {}, locked: [], qNum: 1, openAt: 1000, q: { id: 'q1', key: 'q1', question: 'SECRET Q', answer: 'SECRET A' }, ...fo }, ...over,
});
function setup(s = game()) {
  let t = 5000;
  const waits = [], firsts = [];
  const b = new Buzzers({ onChange() {}, onFirst: () => firsts.push(1), now: () => t, later: (f, ms) => { waits.push(ms); } });
  b.setState(s);
  const links = {};
  ['p1', 'p2', 'p3'].forEach((p, i) => { links[p] = {}; b.connect(p, links[p]); assert.equal(b.join(p, links[p], { teamId: 't' + (i + 1), name: 'N' + p }), null); });
  return { b, links, waits, firsts, key: G.faceoffKey(s), at: (v) => { t = v; } };
}

test('the earliest press wins even when it arrives last', () => {
  const { b, key } = setup();
  b.press('p2', { key, at: 4900 });
  b.press('p3', { key, at: 4950 });
  b.press('p1', { key, at: 4800 });
  b.settle();
  const o = G.buzzOrder(b.state, b.forScreens());
  assert.deepEqual(o.list.map((x) => [x.teamId, x.behind]), [['t1', 0], ['t2', 100], ['t3', 150]]);
  assert.equal(o.current, 't1');
  assert.deepEqual(['p1', 'p2', 'p3'].map((p) => b.forPlayer(p).place), [1, 2, 3]);
});

test('a press that turns up after the order is shown goes to the back', () => {
  const { b, key } = setup();
  b.press('p1', { key, at: 4900 }); b.settle();
  b.press('p2', { key, at: 4000 }); b.settle();
  assert.deepEqual(b.forScreens().list.map((x) => x.teamId), ['t1', 't2']);
});

test('a wrong answer passes to the next in line with a fresh countdown', () => {
  const { b, key } = setup();
  b.press('p1', { key, at: 4800 }); b.press('p2', { key, at: 4900 }); b.settle();
  b.setState(game({ locked: ['t1'], answerFrom: 9000 }));
  const o = G.buzzOrder(b.state, b.forScreens());
  assert.equal(o.current, 't2');
  assert.equal(o.since, 9000);
  assert.equal(b.forPlayer('p1').locked, true);
  assert.equal(b.forPlayer('p2').place, 1);
});

test('presses that must not count', () => {
  const { b, key } = setup(game({ locked: ['t3'] }));
  b.press('p1', { key: 'g1|0|0|old', at: 4900 }); // the last question
  b.press('p1', { key, at: 900 }); // before the buzzers opened
  b.press('p3', { key, at: 4900 }); // already wrong
  b.press('stranger', { key, at: 4900 });
  assert.equal(b.waiting, null);
  b.press('p1', { key, at: 99999 }); // a clock that is ahead counts as now
  b.press('p1', { key, at: 4000 }); // second press
  b.settle();
  assert.deepEqual(b.forScreens().list.map((x) => [x.teamId, x.at]), [['t1', 5000]]);
  b.setState(game({}, { paused: { at: 1 } }));
  b.press('p2', { key, at: 4900 });
  assert.equal(b.waiting, null);
});

test('buzzes reset for a new question and come back after an undo', () => {
  const { b, key } = setup();
  b.press('p1', { key, at: 4900 }); b.settle();
  b.setState(game({ qNum: 2, q: { id: 'q2', key: 'q2' } }));
  assert.deepEqual(b.forScreens().list, []);
  b.setState(game());
  assert.deepEqual(b.forScreens().list.map((x) => x.teamId), ['t1']);
});

test('one phone per team, unless the first is asleep; a removed phone must choose again', () => {
  const { b, links } = setup();
  assert.equal(b.join('p9', {}, { teamId: 't1', name: 'X' }), 'taken');
  b.setAwake('p1', links.p1, false);
  assert.equal(b.join('p9', {}, { teamId: 't1', name: 'X', auto: true }), 'taken');
  assert.equal(b.join('p9', {}, { teamId: 't1', name: 'X' }), null);
  assert.equal(b.forPlayer('p1').you, null);
  b.remove('t2');
  assert.equal(b.join('p2', links.p2, { teamId: 't2', name: 'Y', auto: true }), 'removed');
  assert.equal(b.join('p2', links.p2, { teamId: 't2', name: 'Y' }), null);
  assert.equal(b.join('p7', {}, { teamId: 't3', name: '  ' }), 'name');
});

test('a phone that reconnects keeps its team; the old connection closing late changes nothing', () => {
  const { b, links } = setup();
  const fresh = {};
  b.connect('p1', fresh);
  b.disconnect('p1', links.p1);
  assert.equal(b.forScreens().players.t1.online, true);
  b.disconnect('p1', fresh);
  assert.equal(b.forScreens().players.t1.online, false);
});

test("players' phones never get the question or the answer", () => {
  const { b } = setup();
  assert.doesNotMatch(JSON.stringify(b.forPlayer('p1')), /SECRET/);
});

test('pretend buzzes work only in test mode, and only for teams without a phone', () => {
  const { b, links } = setup();
  b.leave('p3', links.p3);
  b.pretend('t3');
  assert.equal(b.waiting, null);
  b.setState(game({}, { test: { back: {} } }));
  b.pretend('t1'); b.pretend('t3'); b.settle();
  assert.deepEqual(b.forScreens().list.map((x) => x.teamId), ['t3']);
});

test('test buzzes are limited to one every couple of seconds', () => {
  const { b, at } = setup();
  assert.equal(b.testPress('p1'), null); // not once the face-off is on
  b.setState(game({}, { phase: 'faceoff_intro' }));
  assert.equal(b.testPress('p1'), 't1');
  assert.equal(b.testPress('p1'), null);
  assert.equal(b.testPress('p2'), 't2');
  at(7100);
  assert.equal(b.testPress('p1'), 't1');
});

test('the wait fits the slowest phone that could still have been first', () => {
  const { b, links, waits, firsts, key } = setup();
  b.press('p1', { key, at: 4900 });
  assert.deepEqual(waits, [350]); // delays not known yet: the longest wait
  assert.equal(firsts.length, 1);
  b.settle();

  const two = setup();
  two.links.p2.rtt = 200; two.links.p3.rtt = 160;
  two.b.press('p1', { key, at: 4950 });
  assert.deepEqual(two.waits, [130]); // 4950 + 150 + 30 - 5000
  two.b.press('p2', { key, at: 4940 });
  assert.deepEqual(two.waits, [130, 90]); // only p3 is left to wait for
  assert.equal(two.firsts.length, 1);
  two.b.press('p3', { key, at: 4930 }); // everyone is in: no more waiting
  assert.equal(two.b.waiting, null);
  assert.deepEqual(two.b.forScreens().list.map((x) => x.teamId), ['t3', 't2', 't1']);

  const slow = setup();
  slow.links.p2.rtt = 9000; slow.links.p3.rtt = 10;
  slow.b.press('p1', { key, at: 4990 });
  assert.deepEqual(slow.waits, [350]);
  assert.ok(links);
});

test('no waiting for phones that are asleep or out for this question', () => {
  const { b, links, firsts, key } = setup(game({ locked: ['t3'] }));
  b.setAwake('p2', links.p2, false);
  b.press('p1', { key, at: 4990 });
  assert.equal(b.waiting, null);
  assert.equal(b.forScreens().list[0].teamId, 't1');
  assert.equal(firsts.length, 0); // the name went out straight away
});
