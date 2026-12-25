// Game-show sound effects made with the Web Audio API (no sound files needed).
(function () {
  let ctx = null;
  let master = null;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, start, dur, { type = 'sine', vol = 0.3, slideTo = null } = {}) {
    const c = ensure(); if (!c) return;
    const t0 = c.currentTime + start;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  function noise(start, dur, vol = 0.2) {
    const c = ensure(); if (!c) return;
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = c.createGain();
    g.gain.value = vol;
    const f = c.createBiquadFilter();
    f.type = 'highpass'; f.frequency.value = 1500;
    src.connect(f).connect(g).connect(master);
    src.start(c.currentTime + start);
  }

  const notes = (base, steps) => steps.map((s) => base * Math.pow(2, s / 12));

  // ---- song clips ----
  let clip = { url: null, ready: null };

  // plays a decoded clip straight from memory
  function memoryPlayer(buf) {
    let src = null, t0 = 0, from = 0;
    return {
      play(pos, onEnd) {
        const c = ensure();
        const node = src = c.createBufferSource();
        node.buffer = buf;
        node.connect(c.destination);
        node.onended = () => { if (src === node) { src = null; onEnd(); } };
        from = pos;
        t0 = c.currentTime + 0.05;
        node.start(t0, pos);
      },
      stop() {
        const node = src;
        src = null;
        if (node) { try { node.stop(); } catch (e) {} }
        return from + Math.max(0, ctx.currentTime - t0);
      },
    };
  }

  // fallback for a browser that won't decode the file itself: an ordinary audio element
  function elementPlayer(url) {
    const audio = new Audio(url);
    audio.preload = 'auto';
    return {
      play(pos, onEnd) {
        audio.onended = onEnd;
        if (pos > 0.05 || audio.currentTime > 0) { try { audio.currentTime = pos; } catch (e) {} }
        const p = audio.play();
        if (p && p.catch) p.catch(() => {});
      },
      stop() { audio.pause(); return audio.currentTime; },
    };
  }

  const Sound = {
    unlock() { ensure(); },
    // Get a clip ready; resolves to a player { play(fromSeconds, onEnd), stop() -> seconds }.
    loadClip(url) {
      if (clip.url === url) return clip.ready;
      const ready = fetch(url)
        .then((r) => { if (!r.ok) throw new Error('clip ' + r.status); return r.arrayBuffer(); })
        .then((data) => {
          const file = new Blob([data], { type: 'audio/mpeg' }); // decoding uses up the data
          return new Promise((ok, no) => { ensure().decodeAudioData(data, ok, no); })
            .then(memoryPlayer, () => elementPlayer(URL.createObjectURL(file)));
        })
        .catch(() => elementPlayer(url));
      clip = { url, ready };
      return ready;
    },
    tick() { tone(1800, 0, 0.03, { type: 'square', vol: 0.08 }); },
    whoosh() { noise(0, 0.5, 0.15); tone(200, 0, 0.5, { type: 'sawtooth', vol: 0.05, slideTo: 800 }); },
    reveal() {
      notes(523, [0, 4, 7, 12]).forEach((f, i) => tone(f, i * 0.09, 0.25, { type: 'triangle', vol: 0.25 }));
      tone(1046, 0.36, 0.6, { type: 'triangle', vol: 0.25 });
    },
    bigReveal() {
      notes(392, [0, 4, 7, 12, 16, 19, 24]).forEach((f, i) => tone(f, i * 0.07, 0.3, { type: 'square', vol: 0.1 }));
      tone(1568, 0.5, 0.8, { type: 'triangle', vol: 0.25 });
      noise(0.5, 0.6, 0.08);
    },
    jackpot() {
      for (let i = 0; i < 16; i++) tone(notes(784, [0, 4, 7, 12])[i % 4], i * 0.06, 0.12, { type: 'square', vol: 0.08 });
      tone(1568, 1.0, 1.0, { type: 'triangle', vol: 0.3 });
    },
    danger() { tone(220, 0, 0.35, { type: 'sawtooth', vol: 0.18 }); tone(207, 0.35, 0.6, { type: 'sawtooth', vol: 0.18 }); },
    correct() { tone(880, 0, 0.12, { type: 'triangle', vol: 0.25 }); tone(1318, 0.1, 0.3, { type: 'triangle', vol: 0.25 }); },
    wrong() { tone(160, 0, 0.4, { type: 'square', vol: 0.12 }); },
    // a player buzzed in
    buzz() { tone(330, 0, 0.32, { type: 'square', vol: 0.16 }); tone(660, 0, 0.32, { type: 'sawtooth', vol: 0.12 }); },
    buzzer() { tone(110, 0, 1.0, { type: 'sawtooth', vol: 0.25 }); tone(116, 0, 1.0, { type: 'sawtooth', vol: 0.2 }); },
    // clock tick-tock: a short woody click, alternating pitch
    clock(alt) {
      tone(alt ? 1500 : 1900, 0, 0.035, { type: 'square', vol: 0.09 });
      tone(alt ? 750 : 950, 0, 0.06, { type: 'triangle', vol: 0.22 });
      noise(0, 0.025, 0.12);
    },
    // everyone finished early: bright happy chime
    allDone() {
      notes(659, [0, 4, 7, 12]).forEach((f, i) => tone(f, i * 0.08, 0.3, { type: 'triangle', vol: 0.22 }));
      tone(1318, 0.32, 0.7, { type: 'sine', vol: 0.2 });
      tone(1976, 0.4, 0.6, { type: 'sine', vol: 0.08 });
    },
    boom() {
      noise(0, 1.2, 0.5);
      tone(90, 0, 1.0, { type: 'sawtooth', vol: 0.35, slideTo: 35 });
      tone(60, 0.05, 1.2, { type: 'sine', vol: 0.4, slideTo: 25 });
    },
    beep() { tone(1000, 0, 0.12, { type: 'sine', vol: 0.25 }); },
    flame() { noise(0, 0.4, 0.1); tone(300, 0, 0.4, { type: 'sawtooth', vol: 0.05, slideTo: 900 }); },
    drumroll(sec = 1.5) { for (let i = 0; i < sec * 20; i++) noise(i * 0.05, 0.05, 0.05 + 0.1 * (i / (sec * 20))); },
    fanfare() {
      const seq = [[523, 0, 0.15], [523, 0.15, 0.15], [523, 0.3, 0.15], [698, 0.45, 0.6], [880, 1.05, 0.2], [784, 1.25, 0.2], [1046, 1.45, 1.0]];
      seq.forEach(([f, s, d]) => { tone(f, s, d, { type: 'square', vol: 0.1 }); tone(f / 2, s, d, { type: 'triangle', vol: 0.2 }); });
    },
  };
  window.Sound = Sound;
})();
