// WebSocket connection with automatic reconnect and server clock sync.
(function () {
  class Net {
    constructor({ role, pin, onWelcome, onState, onFx, onStatus, onQuestions, onAuthError, onPresence, onOther, pid }) {
      this.role = role;
      this.pin = pin || '';
      this.handlers = { onWelcome, onState, onFx, onStatus, onQuestions, onAuthError, onPresence, onOther };
      this.pid = pid; // a player's phone says who it is
      this.offset = 0; // serverTime - localTime
      this.samples = []; // recent [round trip, offset] pairs; the quickest is the most exact
      this.ws = null;
      this.connected = false;
      this.retry = 500;
      this.lastSeen = Date.now();
      this.connect();
      setInterval(() => this.watchdog(), 4000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        // back from a locked screen: the old connection is often dead without knowing it
        if (this.connected) this.watchdog(); else this.connect();
      });
    }

    now() { return Date.now() + this.offset; }

    url() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${location.host}/ws`;
    }

    status(s) { this.handlers.onStatus && this.handlers.onStatus(s); }

    connect() {
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
      this.status('connecting');
      const ws = new WebSocket(this.url());
      this.ws = ws;
      ws.onopen = () => {
        if (ws !== this.ws) return;
        this.lastSeen = Date.now();
        this.connected = true;
        this.retry = 500;
        this.samples = [];
        ws.send(JSON.stringify({ type: 'hello', role: this.role, pin: this.pin, pid: this.pid }));
        for (let i = 0; i < 6; i++) setTimeout(() => this.ping(), i * 250);
        this.status('connected');
      };
      ws.onmessage = (ev) => {
        if (ws !== this.ws) return;
        this.lastSeen = Date.now();
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        const h = this.handlers;
        switch (msg.type) {
          case 'welcome':
            if (msg.serverNow && !this.samples.length) this.offset = msg.serverNow - Date.now();
            // A new version of the app was deployed while this page was open:
            // reload so the phone and TV never run old code (game state is kept).
            if (msg.build && this.build && msg.build !== this.build) { location.reload(); return; }
            if (msg.build) this.build = msg.build;
            h.onWelcome && h.onWelcome(msg);
            break;
          case 'state': h.onState && h.onState(msg.state); break;
          case 'fx': h.onFx && h.onFx(msg.fx); break;
          case 'questions': h.onQuestions && h.onQuestions(msg.questions); break;
          case 'auth_error': h.onAuthError && h.onAuthError(msg.message); break;
          case 'presence': h.onPresence && h.onPresence(msg); break;
          case 'pong': {
            const t = Date.now();
            const rtt = t - msg.clientSent;
            this.samples.push([rtt, msg.serverNow + rtt / 2 - t]);
            if (this.samples.length > 12) this.samples.shift();
            this.offset = this.samples.reduce((a, b) => (b[0] < a[0] ? b : a))[1];
            break;
          }
          default: h.onOther && h.onOther(msg);
        }
      };
      ws.onclose = () => {
        if (ws !== this.ws) return; // an old connection we already replaced
        this.connected = false;
        this.status('disconnected');
        setTimeout(() => this.connect(), this.retry);
        this.retry = Math.min(this.retry * 1.6, 5000);
      };
      ws.onerror = () => { try { ws.close(); } catch (e) {} };
    }

    send(msg) {
      if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(msg)); return true; }
      return false;
    }

    // rtt: the slowest of the last few round trips, so the server knows how late a press can be
    ping() {
      const recent = this.samples.slice(-5).map((s) => s[0]);
      this.send({ type: 'ping', clientSent: Date.now(), rtt: recent.length ? Math.max.apply(null, recent) : undefined });
    }

    // A connection can die without ever closing (Wi-Fi blip, laptop sleep).
    // We ping every 4s; if nothing has come back for 10s, start a fresh one.
    watchdog() {
      if (this.ws && this.ws.readyState === 1 && Date.now() - this.lastSeen > 10000) {
        const old = this.ws;
        this.ws = null;
        this.connected = false;
        try { old.close(); } catch (e) {}
        this.status('disconnected');
        this.connect();
        return;
      }
      this.ping();
    }
  }
  window.Net = Net;
})();
