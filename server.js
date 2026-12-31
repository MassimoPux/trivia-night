// Spin & Win Trivia server.
// Serves the TV page and the host page, and relays game state between them
// over WebSockets. The host phone is the "brain": it computes the game and
// sends the full state here; the server stores the latest copy and passes it
// on to every TV. If the server restarts (Render free plan can do this), the
// host re-sends its saved copy as soon as it reconnects.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const qrcode = require('qrcode-generator');
const { parseQuestionsCsv } = require('./lib/questions');
const { Buzzers } = require('./lib/buzzers');

const PORT = process.env.PORT || 3000;
const HOST_PIN = (process.env.HOST_PIN || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
// Fingerprint of the app's code; pages reload themselves when it changes.
const BUILD = (() => {
  const h = require('crypto').createHash('md5');
  for (const dir of ['', 'js', 'css']) {
    const d = path.join(PUBLIC_DIR, dir);
    for (const f of fs.readdirSync(d).sort()) {
      const fp = path.join(d, f);
      if (fs.statSync(fp).isFile()) h.update(f).update(fs.readFileSync(fp));
    }
  }
  return h.digest('hex').slice(0, 10);
})();
const QUESTIONS_FILE = process.env.QUESTIONS_FILE || path.join(__dirname, 'questions.csv');

let gameState = null; // latest state sent by the host
let questions = loadQuestions();

function loadQuestions() {
  try {
    const text = fs.readFileSync(QUESTIONS_FILE, 'utf8');
    const list = parseQuestionsCsv(text);
    console.log(`Loaded ${list.length} questions`);
    return list;
  } catch (err) {
    console.error('Could not load questions.csv:', err.message);
    return [];
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
};

const ROUTES = { '/': 'index.html', '/tv': 'tv.html', '/host': 'host.html', '/buzz': 'buzz.html' };

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    // a garbled address (often a bot) must never take the server down
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }

  // QR code for the address players open on their phones
  if (pathname === '/buzz-qr.svg') {
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const qr = qrcode(0, 'M');
    qr.addData(`${proto === 'https' ? 'https' : 'http'}://${req.headers.host}/buzz`);
    qr.make();
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
    return res.end(qr.createSvgTag({ cellSize: 10, margin: 20, scalable: true }));
  }

  if (ROUTES[pathname]) pathname = '/' + ROUTES[pathname];
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const headers = {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
    };
    // byte ranges let the TV jump into a song clip that started a moment ago
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      let start = m[1] ? parseInt(m[1], 10) : data.length - parseInt(m[2], 10);
      let end = m[1] && m[2] ? parseInt(m[2], 10) : data.length - 1;
      start = Math.max(0, start); end = Math.min(end, data.length - 1);
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1 });
      return res.end(data.subarray(start, end + 1));
    }
    res.writeHead(200, { ...headers, 'Content-Length': data.length });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

// To the TVs and host remotes only. Players' phones never get the game state,
// because it has the answers in it.
function broadcast(msg, except) {
  for (const client of wss.clients) {
    if (client !== except && (client.role === 'host' || client.role === 'tv')) send(client, msg);
  }
}

// ---- face-off buzzers ----
const buzzers = new Buzzers({ onChange: shareBuzzers, onFirst: (key) => broadcast({ type: 'first_buzz', key }) });

function shareBuzzers() {
  broadcast(buzzers.forScreens());
  for (const client of wss.clients) if (client.role === 'player') sendPlayer(client);
}

function sendPlayer(ws) {
  const msg = JSON.stringify(buzzers.forPlayer(ws.pid));
  if (msg === ws.lastView || ws.readyState !== ws.OPEN) return;
  ws.lastView = msg;
  ws.send(msg);
}

function hostCount() {
  let n = 0;
  for (const c of wss.clients) if (c.role === 'host') n++;
  return n;
}

function tvCount() {
  let n = 0;
  for (const c of wss.clients) if (c.role === 'tv') n++;
  return n;
}

function announcePresence() {
  broadcast({ type: 'presence', hosts: hostCount(), tvs: tvCount() });
}

wss.on('connection', (ws) => {
  ws.role = 'unknown';
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => ws.terminate()); // corrupt data: drop this connection only

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'hello': {
        if (msg.role === 'host') {
          if (HOST_PIN && msg.pin !== HOST_PIN) {
            return send(ws, { type: 'auth_error', message: 'Wrong host PIN' });
          }
          ws.role = 'host';
          send(ws, { type: 'welcome', build: BUILD, serverNow: Date.now(), state: gameState, questions, pinRequired: !!HOST_PIN });
          send(ws, buzzers.forScreens());
        } else if (msg.role === 'player') {
          if (typeof msg.pid !== 'string' || !msg.pid || msg.pid.length > 40) return;
          ws.role = 'player';
          ws.pid = msg.pid;
          send(ws, { type: 'welcome', build: BUILD, serverNow: Date.now() });
          buzzers.connect(ws.pid, ws);
          sendPlayer(ws);
          break;
        } else {
          ws.role = 'tv';
          send(ws, { type: 'welcome', build: BUILD, serverNow: Date.now(), state: gameState });
          send(ws, buzzers.forScreens());
        }
        announcePresence();
        break;
      }
      case 'ping':
        if (Number.isFinite(msg.rtt) && msg.rtt >= 0) ws.rtt = msg.rtt;
        send(ws, { type: 'pong', clientSent: msg.clientSent, serverNow: Date.now() });
        break;
      case 'state': {
        if (ws.role !== 'host') return;
        if (!msg.state || typeof msg.state !== 'object') return;
        gameState = msg.state;
        broadcast({ type: 'state', state: gameState, serverNow: Date.now() }, ws);
        send(ws, { type: 'ack', version: gameState.version });
        buzzers.setState(gameState);
        break;
      }
      case 'join':
        if (ws.role === 'player') { const no = buzzers.join(ws.pid, ws, msg); if (no) send(ws, { type: 'refused', reason: no }); }
        break;
      case 'leave':
        if (ws.role === 'player') buzzers.leave(ws.pid);
        break;
      case 'awake':
        if (ws.role === 'player') buzzers.setAwake(ws.pid, ws, !!msg.awake);
        break;
      case 'buzz':
        if (ws.role === 'player') buzzers.press(ws.pid, msg);
        break;
      case 'test_buzz': {
        const teamId = ws.role === 'player' && buzzers.testPress(ws.pid);
        if (teamId) broadcast({ type: 'test_buzz', teamId });
        break;
      }
      case 'remove_player':
        if (ws.role === 'host') buzzers.remove(msg.teamId);
        break;
      case 'pretend_buzz':
        if (ws.role === 'host') buzzers.pretend(msg.teamId);
        break;
      case 'reload_questions': {
        if (ws.role !== 'host') return;
        questions = loadQuestions();
        send(ws, { type: 'questions', questions });
        break;
      }
      case 'fx': {
        // one-off effects (sounds) from host to TVs
        if (ws.role !== 'host') return;
        broadcast({ type: 'fx', fx: msg.fx, serverNow: Date.now() }, ws);
        break;
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'player') buzzers.disconnect(ws.pid, ws);
    else announcePresence();
  });
});

// Drop dead connections so presence counts stay right.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 20000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`Spin & Win Trivia running on http://localhost:${PORT}`);
  console.log(`  TV:   http://localhost:${PORT}/tv`);
  console.log(`  Buzz: http://localhost:${PORT}/buzz`);
  console.log(`  Host: http://localhost:${PORT}/host`);
});
