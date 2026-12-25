const { test } = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocket } = require('ws');

const PORT = 3977;

function rawGet(target) {
  return new Promise((resolve, reject) => {
    let out = '';
    const c = net.connect(PORT, '127.0.0.1', () => c.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    c.on('data', (d) => { out += d; });
    c.on('close', () => resolve(out));
    c.on('error', reject);
  });
}

test('garbled requests and messages do not take the server down', async (t) => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT) } });
  t.after(() => srv.kill());
  await new Promise((r) => srv.stdout.on('data', (d) => { if (String(d).includes('running')) r(); }));

  assert.match(await rawGet('/%'), /^HTTP\/1\.1 400/);
  assert.match(await rawGet('//'), /^HTTP\/1\.1 4/);

  for (const junk of ['null', '{broken', 'corrupt frame']) {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.on('error', () => {});
    await new Promise((r) => ws.on('open', r));
    const closed = new Promise((r) => ws.on('close', r));
    if (junk === 'corrupt frame') ws._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    else { ws.send(junk); ws.close(); }
    await closed;
  }

  // a player's phone is told about the game, but never sent the answers
  const open = async (hello) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.got = [];
    ws.on('message', (d) => ws.got.push(String(d)));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify(hello));
    return ws;
  };
  const host = await open({ type: 'hello', role: 'host' });
  const player = await open({ type: 'hello', role: 'player', pid: 'p1' });
  const silent = await open({ type: 'nothing' });
  host.send(JSON.stringify({ type: 'state', state: { gameId: 'g', version: 1, phase: 'faceoff', teams: [{ id: 't1', name: 'Reds', color: '#f00' }], faceoff: { nominees: {}, correct: {}, locked: [], qNum: 1, q: { id: 'q', key: 'q', question: 'QQ', answer: 'SECRET' } } } }));
  await new Promise((r) => setTimeout(r, 200));
  assert.match(player.got.join(), /Reds/);
  assert.doesNotMatch(player.got.join() + silent.got.join(), /SECRET|QQ/);
  for (const ws of [host, player, silent]) ws.close();
  assert.match(await rawGet('/buzz-qr.svg'), /<svg/);
  assert.match(await rawGet('/healthz'), /^HTTP\/1\.1 200/);
});
