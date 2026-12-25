// WebSocket connection with automatic reconnect and server clock sync.
(function () {
  class Net {
    constructor({ role, pin, onWelcome, onState, onFx, onStatus, onQuestions, onAuthError, onPresence }) {
      this.role = role;
      this.pin = pin || '';
      this.handlers = { onWelcome, onState, onFx, onStatus, onQuestions, onAuthError, onPresence };
      this.offset = 0; // serverTime - localTime
      this.bestRtt = Infinity;
      this.ws = null;
      this.connected = false;
      this.retry = 500;
      this.lastSeen = Date.now();
      this.connect();
      setInterval(() => this.watchdog(), 4000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !this.connected) this.connect();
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
        this.bestRtt = Infinity;
        ws.send(JSON.stringify({ type: 'hello', role: this.role, pin: this.pin }));
        this.ping();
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
            if (msg.serverNow && this.bestRtt === Infinity) this.offset = msg.serverNow - Date.now();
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
            if (rtt <= this.bestRtt * 1.5 || rtt < 150) {
              this.bestRtt = Math.min(this.bestRtt, rtt);
              this.offset = msg.serverNow + rtt / 2 - t;
            }
            break;
          }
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

    ping() { this.send({ type: 'ping', clientSent: Date.now() }); }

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
