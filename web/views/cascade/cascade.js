import { autoHideCursor } from "../../shared/cursor.js";
import { AfterglowClient } from "../../shared/client.js";
import { wordTimings } from "../../shared/timing.js";
import {
  clamp01,
  DROP_MS,
  wordEntryState,
  wordSettle,
} from "./spring.js";
import {
  computeCascadeState,
  computeVerticalPositions,
  nextSungFrom,
  pickColors,
  planCascadeRows,
  REF_FS,
  ROW_PITCH_EM,
  UNDERLINE_TOP_EM,
  underlineProgressForRow,
  viewportMetrics,
  wordGroups,
} from "./layout.js";

autoHideCursor();

const ag = new AfterglowClient();

const params = new URLSearchParams(location.search);
const STILL = params.has("still") && params.get("still") !== "0";
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) document.documentElement.classList.add("still");

const reduced = () =>
  params.get("motion") === "reduced" ||
  !!(ag.settings && ag.settings.reduced_motion) ||
  !!(mq && mq.matches);

const linesEl = document.getElementById("lines");
const idleEl = document.getElementById("idle-line");
const cardEl = document.getElementById("card");
const toastEl = document.getElementById("toast");

// Offscreen probe for measuring word widths at 100 px reference size (never called inside per-frame rendering).
const probeEl = document.createElement("span");
probeEl.style.cssText =
  "position:fixed;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;" +
  "font-size:100px;font-weight:800;line-height:1.08;letter-spacing:-0.02em;pointer-events:none;";
document.body.appendChild(probeEl);

const widthCache = new Map(); // text -> px at 100 px
function measureAt100(text) {
  let w = widthCache.get(text);
  if (w !== undefined) return w;
  probeEl.textContent = text;
  w = probeEl.getBoundingClientRect().width || 1;
  widthCache.set(text, w);
  return w;
}

let W = window.innerWidth;
let H = window.innerHeight;
let minDim = Math.min(W, H);

const lineCache = new Map(); // `${trackId}|${lineIdx}` -> built line

function invalidateMeasurements() {
  widthCache.clear();
  for (const ln of lineCache.values()) ln.el.remove();
  lineCache.clear();
  cardCacheKey = "";
}

window.addEventListener("resize", () => {
  W = window.innerWidth;
  H = window.innerHeight;
  minDim = Math.min(W, H);
  invalidateMeasurements();
});

if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    invalidateMeasurements();
  });
}

// ---------- colours ----------
let lastColorKey = "";
function applyColors(track) {
  const { accent, underline } = pickColors(track);
  const key = accent + "|" + underline;
  if (key === lastColorKey) return;
  lastColorKey = key;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--accent", accent);
  rootStyle.setProperty("--underline", underline);
}

// ---------- line DOM & layout ----------
function makeToken(text) {
  const el = document.createElement("span");
  el.className = "tok";
  const base = document.createElement("span");
  base.className = "tok-base";
  base.textContent = text;
  const lit = document.createElement("span");
  lit.className = "tok-lit";
  lit.textContent = text;
  const glow = document.createElement("span");
  glow.className = "tok-glow";
  glow.textContent = text;
  el.append(base, lit, glow);
  return {
    el,
    base,
    lit,
    glow,
    tf: "",
    op: "",
    fl: "",
    bOp: "",
    lOp: "",
    gOp: "",
  };
}

function ensureLineLayout(trackId, idx, line) {
  const key = `${trackId}|${idx}`;
  let ln = lineCache.get(key);
  if (ln && ln.W === W && ln.H === H) {
    ln.used = true;
    return ln;
  }
  if (ln) ln.el.remove();

  const timings = wordTimings(line);
  const groups = wordGroups(line.text, timings);
  const groupTexts = groups.map((g) => g.map((e) => e.text).join(""));
  const groupWidths100 = groupTexts.map((t) => measureAt100(t));
  const plan = planCascadeRows(groupWidths100, W, H);

  const el = document.createElement("div");
  el.className = "line";
  el.style.width = plan.blockW.toFixed(2) + "px";
  el.style.height = plan.blockH.toFixed(2) + "px";

  const rows = [];
  const tokRecords = new Array(timings.length);

  plan.rows.forEach((groupIndices, rIdx) => {
    const rowEl = document.createElement("div");
    rowEl.className = "row";
    rowEl.style.fontSize = plan.fs.toFixed(2) + "px";
    const rowLeft = rIdx * plan.indentPx;
    const rowTop = rIdx * plan.rowPitch;
    rowEl.style.left = rowLeft.toFixed(2) + "px";
    rowEl.style.top = rowTop.toFixed(2) + "px";

    const rowTokens = [];
    for (const gi of groupIndices) {
      const grp = groups[gi];
      const host = document.createElement("span");
      host.className = "grp";
      for (const entry of grp) {
        const tok = makeToken(entry.text);
        tok.timing = timings[entry.ti];
        host.appendChild(tok.el);
        tokRecords[entry.ti] = tok;
        rowTokens.push(tok);
      }
      rowEl.appendChild(host);
    }

    const uWrap = document.createElement("div");
    uWrap.className = "u-wrap";
    const uBar = document.createElement("div");
    uBar.className = "u-bar";
    const uGlow = document.createElement("div");
    uGlow.className = "u-glow";
    uWrap.append(uBar, uGlow);
    rowEl.appendChild(uWrap);

    el.appendChild(rowEl);
    rows.push({
      el: rowEl,
      left: rowLeft,
      top: rowTop,
      uWrap,
      uGlow,
      tokens: rowTokens,
      rowWords: [],
      width: 0,
      uTf: "",
      uOp: "",
      gOp: "",
    });
  });

  linesEl.appendChild(el);

  // Measure row widths and token offsets ONCE right after layout creation.
  for (const r of rows) {
    const rw = r.el.offsetWidth || 1;
    r.width = rw;
    r.uWrap.style.width = rw.toFixed(2) + "px";
    r.rowWords = r.tokens.map((tok) => {
      const left = tok.el.offsetLeft;
      const right = left + tok.el.offsetWidth;
      return {
        left,
        right,
        start_ms: tok.timing.start_ms,
        end_ms: tok.timing.end_ms,
      };
    });
  }

  const posBox = computeVerticalPositions(plan.blockH, 0, H, minDim);
  ln = {
    key,
    idx,
    el,
    W,
    H,
    fs: plan.fs,
    blurMaxPx: Math.max(1.5, plan.fs * 0.075),
    x0: plan.x0,
    blockW: plan.blockW,
    blockH: plan.blockH,
    activeTop: posBox.activeTop,
    activeCenter: posBox.activeCenter,
    rows,
    tokens: tokRecords,
    timings,
    used: true,
    elTf: "",
    elOp: "",
  };
  lineCache.set(key, ln);
  return ln;
}

// ---------- drawing ----------
function setStyle(obj, prop, el, cssProp, val) {
  if (obj[prop] !== val) {
    obj[prop] = val;
    el.style[cssProp] = val;
  }
}

function drawLineInstance(ln, item, lines, trackId, pos, red, audioLevel, beatPulse) {
  let centerY = ln.activeCenter;

  if (item.aboveIndex >= 0 && lines[item.aboveIndex]) {
    const aboveLn = ensureLineLayout(trackId, item.aboveIndex, lines[item.aboveIndex]);
    const vp = computeVerticalPositions(aboveLn.blockH, ln.blockH, H, minDim);
    centerY = ln.activeCenter + (vp.echoCenter - ln.activeCenter) * item.sinkT;
    if (item.driftFrac > 0) {
      centerY += item.driftFrac * H * 0.14;
    }
  } else if (item.role === "gap-exit" && item.driftFrac > 0) {
    centerY = ln.activeCenter + item.driftFrac * H * 0.06;
  }

  const ty = centerY - ln.blockH / 2;
  const tf = `translate3d(${ln.x0.toFixed(1)}px,${ty.toFixed(1)}px,0) scale(${item.scale.toFixed(4)})`;
  const op = item.opacity <= 0.002 ? "0" : item.opacity >= 0.999 ? "1" : item.opacity.toFixed(3);
  setStyle(ln, "elTf", ln.el, "transform", tf);
  setStyle(ln, "elOp", ln.el, "opacity", op);

  const isActive = item.role === "active";

  for (const r of ln.rows) {
    const frac = underlineProgressForRow(r.rowWords, r.width, pos);
    const uTf = `scaleX(${frac.toFixed(4)})`;
    const uOp = isActive && !red && !STILL
      ? (0.84 + 0.16 * audioLevel).toFixed(3)
      : "0.840";
    const gOp = isActive && !red && !STILL && frac > 0.002
      ? (0.14 + 0.68 * audioLevel).toFixed(3)
      : "0";
    setStyle(r, "uTf", r.uWrap, "transform", uTf);
    setStyle(r, "uOp", r.uWrap, "opacity", uOp);
    setStyle(r, "gOp", r.uGlow, "opacity", gOp);

    for (const tok of r.tokens) {
      const t = tok.timing;
      const e = pos - t.start_ms;
      const st = wordEntryState(e, red);
      if (!st.visible) {
        setStyle(tok, "op", tok.el, "opacity", "0");
        continue;
      }

      const isCurrent = isActive && pos >= t.start_ms && pos < t.end_ms;
      const settle = Math.max(wordSettle(pos, t.end_ms, red), item.exitProgress || 0);
      const bOp = Math.min(1, settle * 1.5);
      const lOp = 1 - settle;
      const gPulse = isCurrent && !red ? beatPulse * 0.55 : 0;

      const beatSc = isCurrent && !red && e >= DROP_MS ? 1 + 0.042 * beatPulse : 1;
      const sx = st.sx * beatSc;
      const sy = st.sy * beatSc;
      const dyPx = st.yEm * ln.fs;

      let wTf = "";
      if (Math.abs(dyPx) > 0.05 || Math.abs(sx - 1) > 0.0005 || Math.abs(sy - 1) > 0.0005) {
        wTf = `translate3d(0,${dyPx.toFixed(2)}px,0) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
      }
      const wOp = st.op >= 0.999 ? "1" : st.op.toFixed(3);
      const wFl = st.blurNorm > 0.01 ? `blur(${(st.blurNorm * ln.blurMaxPx).toFixed(2)}px)` : "";

      setStyle(tok, "tf", tok.el, "transform", wTf);
      setStyle(tok, "op", tok.el, "opacity", wOp);
      setStyle(tok, "fl", tok.el, "filter", wFl);
      setStyle(tok, "bOp", tok.base, "opacity", bOp >= 0.999 ? "1" : bOp <= 0.001 ? "0" : bOp.toFixed(3));
      setStyle(tok, "lOp", tok.lit, "opacity", lOp >= 0.999 ? "1" : lOp <= 0.001 ? "0" : lOp.toFixed(3));
      setStyle(tok, "gOp", tok.glow, "opacity", gPulse <= 0.002 ? "0" : gPulse.toFixed(3));
    }
  }
}

// ---------- idle breathing line ----------
let lastIdleTf = "";
let lastIdleOp = "";
let lastIdleW = "";

function drawIdleLine(idleState, lines, trackId, now, red) {
  if (!idleState.visible) {
    if (lastIdleOp !== "0") {
      idleEl.style.opacity = "0";
      lastIdleOp = "0";
    }
    return;
  }

  let x = (W - minDim * 0.22) / 2;
  let y = H * 0.40;
  let barW = minDim * 0.22;

  if (idleState.targetLineIndex >= 0 && lines[idleState.targetLineIndex]) {
    const tl = ensureLineLayout(trackId, idleState.targetLineIndex, lines[idleState.targetLineIndex]);
    x = tl.x0 + (tl.rows[0] ? tl.rows[0].left : 0);
    y = tl.activeTop + tl.fs * UNDERLINE_TOP_EM;
    const r0w = tl.rows[0] ? tl.rows[0].width : barW;
    barW = Math.max(minDim * 0.11, Math.min(r0w, minDim * 0.34));
  }

  const breath = STILL || red ? 0.65 : 0.5 + 0.5 * Math.sin(now / 1350);
  const scaleX = STILL || red ? 1 : 0.94 + 0.10 * breath;
  const op = idleState.opacity * (0.30 + 0.24 * breath);

  const wStr = barW.toFixed(1) + "px";
  const tfStr = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scaleX(${scaleX.toFixed(4)})`;
  const opStr = op <= 0.002 ? "0" : op.toFixed(3);

  if (wStr !== lastIdleW) {
    idleEl.style.width = wStr;
    lastIdleW = wStr;
  }
  if (tfStr !== lastIdleTf) {
    idleEl.style.transform = tfStr;
    lastIdleTf = tfStr;
  }
  if (opStr !== lastIdleOp) {
    idleEl.style.opacity = opStr;
    lastIdleOp = opStr;
  }
}

// ---------- dim static card (loading / plain / instrumental / not_found) ----------
let cardCacheKey = "";
let cardOn = false;

function drawCard(track, on) {
  if (on && track) {
    const title = String(track.title || "").trim();
    const artist = String(track.artist || "").trim();
    const key = `${track.id}|${title}|${artist}|${W}x${H}`;
    if (key !== cardCacheKey) {
      cardCacheKey = key;
      cardEl.textContent = "";

      const m = viewportMetrics(W, H);
      const words = title.split(/\s+/).filter(Boolean);
      const widths100 = words.map((w) => measureAt100(w));
      const titlePlan = planCascadeRows(widths100, W, H, {
        maxRows: 3,
        maxFs: m.minDim * (m.portrait ? 0.082 : 0.086),
        maxBlockH: H * 0.42,
      });

      const titleFs = titlePlan.fs;
      const artistStep = titlePlan.rows.length;
      const artistIndent = artist ? Math.min(artistStep * titlePlan.indentPx, m.maxBlockW * 0.28) : 0;
      const maxArtistW = Math.max(1, m.maxBlockW - artistIndent);
      const artistFs = artist
        ? Math.min(titleFs * 0.54, (maxArtistW * REF_FS) / Math.max(1, measureAt100(artist)))
        : 0;
      const artistW = artist ? (measureAt100(artist) * artistFs) / REF_FS : 0;

      const blockW = Math.max(titlePlan.blockW, artist ? artistIndent + artistW : 0);
      const titleH = titlePlan.rows.length ? titlePlan.rows.length * titlePlan.rowPitch : 0;
      const gapY = title && artist ? titleFs * 0.24 : 0;
      const artistH = artist ? artistFs * 1.2 : 0;
      const totalH = titleH + gapY + artistH;

      const blockEl = document.createElement("div");
      blockEl.className = "card-block";
      const bx = (W - blockW) / 2;
      const by = (H - totalH) / 2;
      blockEl.style.transform = `translate3d(${bx.toFixed(1)}px,${by.toFixed(1)}px,0)`;

      titlePlan.rows.forEach((groupIndices, rIdx) => {
        const rEl = document.createElement("div");
        rEl.className = "card-row";
        rEl.style.fontSize = titleFs.toFixed(2) + "px";
        rEl.style.left = (rIdx * titlePlan.indentPx).toFixed(1) + "px";
        rEl.style.top = (rIdx * titlePlan.rowPitch).toFixed(1) + "px";
        rEl.textContent = groupIndices.map((gi) => words[gi]).join(" ");
        if (rIdx === titlePlan.rows.length - 1) {
          const rule = document.createElement("div");
          rule.className = "card-rule";
          rule.style.top = (titleFs * UNDERLINE_TOP_EM).toFixed(1) + "px";
          rule.style.width = (titlePlan.rowWidths[rIdx] || titleFs).toFixed(1) + "px";
          rEl.appendChild(rule);
        }
        blockEl.appendChild(rEl);
      });

      if (artist) {
        const aEl = document.createElement("div");
        aEl.className = "card-row card-artist";
        aEl.style.fontSize = artistFs.toFixed(2) + "px";
        aEl.style.left = artistIndent.toFixed(1) + "px";
        aEl.style.top = (titleH + gapY).toFixed(1) + "px";
        aEl.textContent = artist;
        blockEl.appendChild(aEl);
      }

      cardEl.appendChild(blockEl);
    }
  }

  if (!track && cardCacheKey) {
    cardCacheKey = "";
    cardEl.textContent = "";
  }
  if (on !== cardOn) {
    cardOn = on;
    cardEl.classList.toggle("on", on);
  }
}

// ---------- audio reactivity ----------
const AUDIO_FRESH_MS = 800;
let lastAudioAt = -1e9;
let lastBeatSeen = false;
let beatPulse = 0;
let smoothLevel = 0;

ag.on("audio", (msg) => {
  lastAudioAt = performance.now();
  if (msg && msg.beat && !lastBeatSeen) {
    beatPulse = 1;
  }
  lastBeatSeen = !!(msg && msg.beat);
});

// ---------- main frame loop ----------
let lastTrackKey = "";
let lastFrameNow = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  now = now || performance.now();
  const dt = Math.min(100, Math.max(0, now - lastFrameNow));
  lastFrameNow = now;

  const red = reduced();
  document.documentElement.classList.toggle("reduced", red);

  const track = ag.track;
  applyColors(track);

  const lyr = ag.lyrics;
  const synced =
    !!track &&
    !!lyr &&
    lyr.track_id === track.id &&
    lyr.status === "synced" &&
    ag.syncedLines.length > 0;

  const trackKey = (track ? track.id : "") + "|" + (lyr ? `${lyr.track_id}:${lyr.status}` : "");
  if (trackKey !== lastTrackKey) {
    lastTrackKey = trackKey;
    for (const ln of lineCache.values()) ln.el.remove();
    lineCache.clear();
  }

  const freshAudio =
    !STILL &&
    !red &&
    !!(ag.playback && ag.playback.playing) &&
    now - lastAudioAt < AUDIO_FRESH_MS &&
    ag.audio;
  if (freshAudio) {
    const targetLevel = clamp01(ag.audio.level || 0);
    smoothLevel += (targetLevel - smoothLevel) * (1 - Math.exp(-dt / 85));
    beatPulse = Math.max(0, beatPulse - dt / 220);
  } else {
    smoothLevel = 0;
    beatPulse = 0;
  }

  for (const ln of lineCache.values()) ln.used = false;

  if (synced) {
    const lines = ag.syncedLines;
    const pos = ag.livePositionMs();
    const state = computeCascadeState(lines, pos, red);
    const visibleSet = new Set();

    for (const item of state.visibleLines) {
      visibleSet.add(item.index);
      const ln = ensureLineLayout(track.id, item.index, lines[item.index]);
      drawLineInstance(ln, item, lines, track.id, pos, red, smoothLevel, beatPulse);
    }

    // Pre-build the next sung line quietly offscreen (opacity 0) so transitions never stall.
    const activeItem = state.visibleLines.find((v) => v.role === "active");
    if (activeItem) {
      const nxt = nextSungFrom(lines, activeItem.index + 1);
      if (nxt >= 0) ensureLineLayout(track.id, nxt, lines[nxt]);
    }

    drawIdleLine(state.idle, lines, track.id, now, red);

    for (const ln of lineCache.values()) {
      if (ln.used && !visibleSet.has(ln.idx)) {
        setStyle(ln, "elOp", ln.el, "opacity", "0");
      }
    }
  } else {
    drawIdleLine({ visible: false, opacity: 0, targetLineIndex: -1 }, [], "", now, red);
  }

  for (const [key, ln] of lineCache) {
    if (!ln.used) {
      ln.el.remove();
      lineCache.delete(key);
    }
  }

  drawCard(track, !!track && !synced);
}

requestAnimationFrame(frame);

// ---------- [ and ] offset keys ----------
let toastTimer = 0;
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  let delta = 0;
  if (e.key === "[") delta = -50;
  else if (e.key === "]") delta = 50;
  else return;
  const val = ag.setOffset(ag.lyricsOffsetMs + delta);
  toastEl.textContent = `Lyrics offset ${val > 0 ? "+" : ""}${val} ms`;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), 1400);
});
