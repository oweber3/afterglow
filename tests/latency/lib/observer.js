// Injected into every lyric view page BEFORE the view's own scripts (Playwright
// addInitScript). It never edits the view; it only watches it:
//   1. taps the view's own WebSocket (same messages, same moment) to keep a
//      mirror of track / playback / lyrics / settings, and computes the lyric
//      position exactly like web/shared/client.js: positionMs() + lyrics_offset_ms
//      (without the position guard), from Date.now().
//   2. wraps requestAnimationFrame so that right AFTER the view's frame callback
//      has run, it reads what the view has put on screen (see OBS below).
//   3. matches that against the true word start times (line.words[i].start_ms
//      from the lyrics message, no visual lead). Line-synced lyrics (no
//      words): only each line's first word, against the line's start_ms.
// Clock: Date.now() (page clock, same epoch as Node's Date.now()). Position:
// lyric position in ms at the moment of the frame callback.
(() => {
  const VIEW = window.__LAT_VIEW;
  const S = (window.__lat = {
    view: VIEW, track: null, playback: null, offset: 0, lyrics: null,
    expected: [], expectedTrack: null, byTrack: {},
    frames: 0, lastT: -1, lastWall: 0, gaps: [], fills: [], armed: null, errors: [],
  });

  // ---- 1. WebSocket tap -------------------------------------------------
  const NativeWS = window.WebSocket;
  window.WebSocket = class extends NativeWS {
    constructor(...a) {
      super(...a);
      this.addEventListener("message", (ev) => {
        try { tap(JSON.parse(ev.data)); } catch (e) { S.errors.push(String(e)); }
      });
    }
  };
  function tap(m) {
    if (m.type === "track") S.track = m.track || null;
    else if (m.type === "playback") S.playback = m;
    else if (m.type === "settings") S.offset = Number(m.lyrics_offset_ms) || 0;
    else if (m.type === "lyrics") { S.lyrics = m; buildExpected(m); }
  }
  function posAt(now) {
    const p = S.playback;
    if (!p) return 0;
    const rate = typeof p.rate === "number" && isFinite(p.rate) ? p.rate : 1;
    let pos = p.playing ? p.position_ms + (now - p.sampled_at_ms) * rate : p.position_ms;
    const dur = S.track && S.track.duration_ms;
    if (dur) pos = Math.min(pos, dur);
    return Math.max(pos, 0) + S.offset;
  }
  S.posAt = posAt;

  function buildExpected(m) {
    const exp = [];
    if (m.status === "synced") {
      let prevTexts = [];
      (m.lines || []).forEach((line, k) => {
        const ws = line.words;
        if (Array.isArray(ws) && ws.length) {
          // Word-synced: every word has a true start time.
          const texts = ws.map((w) => w.text.trim());
          const sig = texts.join("\u0001");
          ws.forEach((w, i) => exp.push({
            track: m.track_id, k, i, text: texts[i], line: sig, src: "word", first: i === 0,
            start: w.start_ms, done: false, missed: false, delay: null, wall: null, amb: false,
          }));
          prevTexts = texts;
          return;
        }
        // Line-synced: only the line's start is true (the later words' times
        // are the views' own estimate), so only each line's first word counts.
        const texts = String(line.text || "").split(/\s+/).filter(Boolean);
        if (!texts.length) { prevTexts = []; return; } // instrumental gap
        exp.push({
          track: m.track_id, k, i: 0, text: texts[0], line: texts.join("\u0001"), src: "line", first: true,
          start: line.start_ms, done: false, missed: false, delay: null, wall: null, amb: false,
          // Text-only views can't tell it from the same word elsewhere in this
          // line or at the end of the previous one (those words have no true time).
          ambLocal: texts.slice(1).includes(texts[0]) || prevTexts.includes(texts[0]),
        });
        prevTexts = texts;
      });
    }
    exp.sort((a, b) => a.start - b.start);
    // Words whose text also occurs within 1.5 s elsewhere cannot be told apart by
    // views that only expose "the current word's text" (kinetic, constellation).
    for (const e of exp) e.amb = !!e.ambLocal || exp.some((o) => o !== e && o.text === e.text && Math.abs(o.start - e.start) < 1500);
    S.expected = exp;
    S.expectedTrack = m.track_id;
    S.byTrack[m.track_id] = exp;
    S.ptr = 0;
  }

  // ---- 3. what is on screen (per view) ---------------------------------
  // Each OBS function returns the words the view currently shows as "lit /
  // current and clearly visible" (effective opacity >= 0.5): [{text, line?, idx?}]
  // (line = the line's word texts joined by \u0001, idx = word index in the line,
  // only for views whose DOM exposes them).
  const SEP = "\u0001";
  const eff = (el) => {
    let o = 1;
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      o *= parseFloat(getComputedStyle(e).opacity);
      if (!(o > 0)) return 0;
    }
    return o;
  };
  // Views whose lit words stay lit: one container per line, words in DOM order.
  function litWords(containers, wordsOf, textOf, litOf) {
    const out = [];
    for (const c of containers) {
      const ws = Array.from(wordsOf(c));
      if (!ws.length) continue;
      const texts = ws.map(textOf);
      const sig = texts.join(SEP);
      ws.forEach((w, i) => { if (litOf(w, c)) out.push({ text: texts[i], line: sig, idx: i }); });
    }
    return out;
  }
  const OBS = {
    // Current word = a row in #words with opacity >= 0.5 and scale >= 0.45
    // (slot 0 is full size, earlier words in slots 1..3 are at most 0.29).
    kinetic() {
      const out = [];
      for (const row of document.querySelectorAll("#words > .row")) {
        const wrap = row.querySelector(".wrap > span");
        if (!wrap) continue;
        const op = parseFloat(row.style.opacity);
        const sc = /scale\(([-\d.]+)\)/.exec(row.style.transform);
        if (op >= 0.5 && sc && parseFloat(sc[1]) >= 0.45) out.push({ text: wrap.textContent });
      }
      return out;
    },
    // Canvas: every fillText call is recorded (hooked below). Current word is
    // drawn bold (font weight 700) at globalAlpha >= 0.5.
    constellation() {
      return S.fills.filter((f) => f.bold && f.a >= 0.5).map((f) => ({ text: f.text }));
    },
    // Word = div.word in a non-static .line; letters .l; lit once its first
    // letter has class c (being sung) or d (sung). Visible = .line and #root opacity.
    ribbon() {
      return litWords(
        document.querySelectorAll("#lines > .line:not(.static)"),
        (c) => c.querySelectorAll(".word"),
        (w) => Array.from(w.querySelectorAll(".l")).map((l) => l.textContent).join(""),
        (w, c) => {
          const l = w.querySelector(".l");
          return !!l && (l.classList.contains("c") || l.classList.contains("d")) && eff(c) >= 0.5;
        },
      );
    },
    // Word = .w in a .sign; lit when the .lit stack's effective opacity >= 0.5.
    neon() {
      return litWords(
        document.querySelectorAll("#stage > .sign"),
        (c) => c.querySelectorAll(".w"),
        (w) => w.querySelector(".t").textContent,
        (w) => eff(w.querySelector(".lit")) >= 0.5,
      );
    },
    // Word = .tok in a .line; visible when its effective opacity >= 0.5.
    cascade() {
      return litWords(
        document.querySelectorAll("#lines > .line"),
        (c) => c.querySelectorAll(".tok"),
        (w) => w.querySelector(".tok-base").textContent,
        (w) => eff(w) >= 0.5,
      );
    },
    // Word = span.w in a bubble; visible when its effective opacity >= 0.5
    // (unsung words are dimmed to 0.24).
    bubbles() {
      return litWords(
        document.querySelectorAll("#stack .bubble:not(.dots)"),
        (c) => c.querySelectorAll(".w"),
        (w) => w.textContent,
        (w) => eff(w) >= 0.5,
      );
    },
  };
  S.obs = () => (OBS[VIEW] ? OBS[VIEW]() : []);

  // canvas hook (constellation)
  const proto = CanvasRenderingContext2D.prototype;
  const origFill = proto.fillText;
  proto.fillText = function (t, ...rest) {
    if (VIEW === "constellation") S.fills.push({ text: String(t), a: this.globalAlpha, bold: /^bold\b/.test(this.font) || /^7\d\d\b/.test(this.font) });
    return origFill.call(this, t, ...rest);
  };

  const same = (e, o) => o.text === e.text && (o.idx == null || o.idx === e.i) && (o.line == null || o.line === e.line);

  // ---- 2. rAF wrapper ---------------------------------------------------
  const nativeRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => nativeRAF((t) => {
    if (t !== S.lastT) { S.fills = []; }
    try { cb(t); } finally { try { after(t); } catch (e) { S.errors.push(String(e)); } }
  });
  function after(t) {
    const now = Date.now();
    if (t !== S.lastT) {
      if (S.lastT >= 0) S.gaps.push(t - S.lastT);
      S.lastT = t; S.frames++;
    }
    if (!S.recording && !S.armed) return;
    const pos = posAt(now);
    const shown = S.obs();
    if (S.recording) {
      let i = S.ptr || 0;
      const ex = S.expected;
      while (i < ex.length && ex[i].done) i++;
      S.ptr = i;
      for (let j = i; j < ex.length; j++) {
        const e = ex[j];
        if (e.done) continue;
        if (pos < e.start - 300) break;
        if (pos > e.start + 2500) { e.done = true; e.missed = true; continue; }
        if (shown.some((o) => same(e, o))) { e.done = true; e.delay = pos - e.start; e.wall = now; }
      }
    }
    const a = S.armed;
    if (a && a.hit == null && shown.some((o) => a.targets.some((e) => same(e, o)))) { a.hit = now; a.pos = pos; }
  }
  // chain helpers: S.arm([{text, line, i}]) then read S.armed.hit
  S.arm = (targets) => { S.armed = { targets, hit: null, pos: null }; };
  S.disarm = () => { S.armed = null; };
  S.start = () => { S.recording = true; S.gaps = []; S.frames = 0; };
  S.stop = () => { S.recording = false; };
})();
