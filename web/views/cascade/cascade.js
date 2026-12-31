import { autoHideCursor } from "../../shared/cursor.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { createClient } from "../../shared/demo.js"; // AfterglowClient, or the demo song with ?demo=1
import { wordTimings } from "../../shared/timing.js";
import { mountStatus, statusOf, timedLines } from "../../shared/lyricstatus.js";
import { frameGate, followQuality, quietCap } from "../../shared/framecap.js";
import { textScale, accentFor, lyricsFont, lyricsAlign, backgroundMode, backgroundsFor, fullLine, AHEAD_OPACITY } from "../../shared/prefs.js";
import { applyLyricsFontVars, loadLyricsFont } from "../../shared/fonts.js";
import { mountControlBar } from "../../shared/controlbar.js";
import { mountQuickPanel, viewQuickOptions } from "../../shared/quickpanel.js";
import { createBackdrop } from "../../shared/backdrop.js";
import {
  clamp01,
  driftDue,
  DROP_MS,
  lerp,
  SHIMMER_MS,
  smoothstep,
  wordEntryState,
  wordRippleState,
  wordSettle,
} from "./spring.js";
import {
  bandScale,
  computeCascadeState,
  computeVerticalPositions,
  ECHO_SCALE,
  lyricsBand,
  nextSungFrom,
  pickColors,
  planCascadeRows,
  REF_FS,
  rowExitProgress,
  UNDERLINE_TOP_EM,
  underlineProgressForRow,
  viewportMetrics,
  wordGroups,
} from "./layout.js";
import {
  cardPlacement,
  ECHO_GAIN,
  GLOW_GAIN,
  MOVEMENT_GAIN,
  readOptions,
  themeColors,
} from "./options.js";
import { mountSongCard, songProgress } from "./card.js";

autoHideCursor();

const ag = createClient();
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// ---- the Settings button on the player bar: a small panel with this view's look ----
export const QUICK_SETTINGS = viewQuickOptions("cascade"); // web/shared/data/viewoptions.json
mountQuickPanel(ag, { title: "Cascade", groups: QUICK_SETTINGS, bar: mountControlBar(ag, { avoidTop: ["#title-card"] }) });

const params = new URLSearchParams(location.search);
const STILL = params.has("still") && params.get("still") !== "0";
// Every look that has no words of its own to show carries the shared status line (AG33).
const statusLine = mountStatus(document);
const mq = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
if (STILL) document.documentElement.classList.add("still");

const reduced = () =>
  params.get("motion") === "reduced" ||
  !!(ag.settings && ag.settings.reduced_motion) ||
  !!(mq && mq.matches);

const bgGlowEl = document.getElementById("bg-glow");
const linesEl = document.getElementById("lines");
const idleEl = document.getElementById("idle-line");
const cardEl = document.getElementById("title-card");
const song = mountSongCard(document.getElementById("song"));
const toastEl = document.getElementById("toast");

// Offscreen probe for measuring word widths at 100 px reference size (never called inside frame()).
const probeEl = document.createElement("span");
probeEl.style.cssText =
  "position:fixed;left:-9999px;top:-9999px;visibility:hidden;white-space:nowrap;" +
  "font-size:100px;font-weight:var(--lyrics-wb,800);line-height:1.08;letter-spacing:-0.02em;pointer-events:none;" +
  "text-transform:var(--cascade-case,none);";
document.body.appendChild(probeEl);

const widthCache = new Map();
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

let ts = 1;   // lyrics_text_scale, read when the settings change
let wholeLine = fullLine(ag.settings);   // lyrics_full_line: words still to come wait in gray
ag.on("settings", () => { wholeLine = fullLine(ag.settings); });
ag.on("settings", () => {
  const v = textScale(ag.settings, "cascade");
  if (v === ts) return;
  ts = v;
  invalidateMeasurements();   // every line is laid out again at the new size
});

// ---------- look options (options.js): URL parameter, then settings, then default ----------
let opt = readOptions(ag.settings, params);
let band = lyricsBand(W, H, 0);   // where lyrics may go: below a top card, above the player bar
let echoGain = 1, glowGain = 1, moveGain = 1;

// The card's style and place, then the band the lyrics keep to (measured only on a change).
function placeCard() {
  const place = cardPlacement(opt.cardpos, W, H);
  song.setStyle(opt.card, place);
  const top = opt.card !== "off" && place !== "bottom-left";
  band = lyricsBand(W, H, top ? song.reservedBottom() : 0);
}

function applyOptions(first) {
  const prev = first ? {} : appliedOpt;
  appliedOpt = opt;
  const root = document.documentElement;
  echoGain = ECHO_GAIN[opt.echo];
  glowGain = GLOW_GAIN[opt.glow];
  moveGain = MOVEMENT_GAIN[opt.movement];
  root.classList.remove("u-sweep", "u-line", "u-off", "hl-glow", "hl-color", "hl-none");
  root.classList.add("u-" + opt.underline, "hl-" + opt.highlight);
  root.style.setProperty("--cascade-case", opt.case === "upper" ? "uppercase" : opt.case === "lower" ? "lowercase" : "none");
  if (prev.theme !== opt.theme) lastColorKey = "";
  if (prev.card !== opt.card || prev.cardpos !== opt.cardpos) placeCard();
  if (["card", "cardpos", "case"].some((k) => prev[k] !== opt[k])) invalidateMeasurements();
}
let appliedOpt = opt;   // applyOptions(true) runs just before the first frame
ag.on("settings", () => {
  opt = readOptions(ag.settings, params);
  applyOptions(false);
});

window.addEventListener("resize", () => {
  W = window.innerWidth;
  H = window.innerHeight;
  minDim = Math.min(W, H);
  placeCard();
  invalidateMeasurements();
});

if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    invalidateMeasurements();
  });
}

// lyrics_font: loaded first, then switched and every line measured again at once (no jump).
// lyrics_align: "view" = the stair-stepped rows; "left" = rows flush left at the left edge of the
// widest block the view allows; "center" = rows centred under each other in a centred block.
let fontWanted = "view", align = "view";
ag.on("settings", () => {
  const a = lyricsAlign(ag.settings);
  if (a !== align) { align = a; invalidateMeasurements(); }
  const f = lyricsFont(ag.settings);
  if (f === fontWanted) return;
  fontWanted = f;
  loadLyricsFont(document.fonts, f).then(() => {
    if (fontWanted !== f) return;
    applyLyricsFontVars(f, document.documentElement.style);
    invalidateMeasurements();
  });
});
if (document.fonts) document.fonts.addEventListener("loadingdone", () => invalidateMeasurements());

// ---------- colours ----------
let lastColorKey = "";
function applyColors(track) {
  const c = pickColors(themeColors(opt.theme, track, accentFor(track, ag.settings)));
  const key = `${c.accent}|${c.accentLight}|${c.pal1}|${c.pal2}`;
  if (key === lastColorKey) return;
  lastColorKey = key;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--accent", c.accent);
  rootStyle.setProperty("--accent-light", c.accentLight);
  rootStyle.setProperty("--pal1", c.pal1);
  rootStyle.setProperty("--pal2", c.pal2);
  rootStyle.setProperty("--row-tint-0", c.rowTint0);
  rootStyle.setProperty("--row-tint-1", c.rowTint1);
}

// ---------- line DOM & layout ----------
function makeToken(text, tokIndex, totalTokens) {
  const el = document.createElement("span");
  el.className = "tok";
  const base = document.createElement("span");
  base.className = "tok-base";
  base.textContent = text;
  const glow = document.createElement("span");
  glow.className = "tok-glow off";
  glow.textContent = text;
  const lit = document.createElement("span");
  lit.className = "tok-lit";
  lit.textContent = text;
  // DOM order: base -> glow -> lit so gradient text sits cleanly on top of glow.
  el.append(base, glow, lit);

  const ripple = document.createElement("div");
  ripple.className = tokIndex === totalTokens - 1 ? "u-ripple last off" : "u-ripple off";

  return {
    el,
    base,
    glow,
    lit,
    ripple,
    ti: tokIndex,
    isLast: tokIndex === totalTokens - 1,
    tf: "",
    op: "",
    fl: "",
    bOp: "",
    lOp: "",
    gOp: "",
    rTf: "",
    rOp: "",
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
  const m = viewportMetrics(W, H);
  // lyrics_align: no stair steps; the band (card, player bar)
  // shrinks the height limit so the line and the echo below it still fit
  const flat = {
    ...(align === "view" ? {} : { indentEm: 0 }),
    maxBlockH: m.maxBlockH * bandScale(band, H),
  };
  const scale = ts;   // the view's lyric size
  let plan = planCascadeRows(groupWidths100, W, H, flat);
  let maxBlockW = m.maxBlockW;
  if (scale < 1) {
    // smaller: plan again with the size the line had, times the factor, as the cap
    plan = planCascadeRows(groupWidths100, W, H, { ...flat, maxFs: plan.fs * scale });
  } else if (scale > 1) {
    // bigger: a higher size cap and a little more width; the height limit keeps the block clear of the echo below
    maxBlockW = Math.min(m.maxBlockW * (1 + (scale - 1) * 0.5), W * 0.9);
    plan = planCascadeRows(groupWidths100, W, H, { ...flat, maxFs: m.maxFs * scale, maxBlockW });
  }

  const el = document.createElement("div");
  el.className = "line";
  el.style.width = plan.blockW.toFixed(2) + "px";
  el.style.height = plan.blockH.toFixed(2) + "px";

  const rows = [];
  const tokRecords = new Array(timings.length);

  plan.rows.forEach((groupIndices, rIdx) => {
    const rowEl = document.createElement("div");
    rowEl.className = `row r${rIdx % 2}`;
    rowEl.style.fontSize = plan.fs.toFixed(2) + "px";
    const rx0 = rIdx * plan.indentPx;
    const ry0 = rIdx * plan.rowPitch;

    const rowTokens = [];
    for (const gi of groupIndices) {
      const grp = groups[gi];
      const host = document.createElement("span");
      host.className = "grp";
      for (const entry of grp) {
        const tok = makeToken(entry.text, entry.ti, timings.length);
        tok.timing = timings[entry.ti];
        host.appendChild(tok.el);
        tokRecords[entry.ti] = tok;
        rowTokens.push(tok);
      }
      rowEl.appendChild(host);
    }

    const uWrap = document.createElement("div");
    uWrap.className = "u-wrap";
    const uClip = document.createElement("div");
    uClip.className = "u-clip";
    const uTrace = document.createElement("div");
    uTrace.className = "u-trace";
    const uShimmer = document.createElement("div");
    uShimmer.className = "u-shimmer off";
    uClip.append(uTrace, uShimmer);
    const uHead = document.createElement("div");
    uHead.className = "u-head off";
    uWrap.append(uClip, uHead);
    for (const tok of rowTokens) uWrap.appendChild(tok.ripple);
    rowEl.appendChild(uWrap);

    el.appendChild(rowEl);
    rows.push({
      el: rowEl,
      rIdx,
      rx0,
      ry0,
      uWrap,
      uTrace,
      uShimmer,
      uHead,
      tokens: rowTokens,
      rowWords: [],
      width: 0,
      endMs: rowTokens.length ? rowTokens[rowTokens.length - 1].timing.end_ms : line.end_ms,
      rTf: "",
      rOp: "",
      rFl: "",
      uTf: "",
      uOp: "",
      hTf: "",
      hOp: "",
      sTf: "",
      sOp: "",
    });
  });

  linesEl.appendChild(el);

  // Measure row widths and token offsets ONCE right after layout creation.
  for (const r of rows) {
    const rw = r.el.offsetWidth || 1;
    r.width = rw;
    r.uWrap.style.width = rw.toFixed(2) + "px";
    if (align === "center") r.rx0 = Math.max(0, (plan.blockW - rw) / 2);
    r.rowWords = r.tokens.map((tok) => {
      const left = tok.el.offsetLeft;
      const right = left + tok.el.offsetWidth;
      const cx = (left + right) * 0.5;
      tok.ripple.style.left = cx.toFixed(1) + "px";
      return {
        left,
        right,
        start_ms: tok.timing.start_ms,
        end_ms: tok.timing.end_ms,
      };
    });
  }

  const posBox = computeVerticalPositions(plan.blockH, 0, H, minDim, band);
  ln = {
    key,
    idx,
    el,
    W,
    H,
    fs: plan.fs,
    blurMaxPx: Math.max(1.5, plan.fs * 0.068),
    echoBlurPx: Math.max(0.8, minDim * 0.0014),
    // left: every line starts at the same place, the left edge of the widest allowed block
    x0: align === "left" ? Math.min(plan.x0, (W - maxBlockW) / 2) : plan.x0,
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

// The glow, the ripples and the underline's head and shimmer are invisible (opacity 0) most of
// the time. While they are, they leave the page (.off, display: none): each one otherwise keeps a
// composited layer that costs on every frame although it draws nothing. Same pixels either way.
function setFade(obj, prop, el, val) {
  if (obj[prop] !== val) {
    obj[prop] = val;
    el.style.opacity = val;
    el.classList.toggle("off", val === "0");
  }
}

// Slow idle 3D tilt (frozen by ?still=1, off with reduced motion).
function blockTilt(now, red) {
  if (red) return { rx: 0, ry: 0 };
  if (STILL) return { rx: 2.2, ry: -3.2 };
  return {
    rx: 1.8 + 2.0 * Math.sin(now / 5200),
    ry: -1.2 + 3.2 * Math.cos(now / 6700),
  };
}

function drawLineInstance(ln, item, lines, trackId, pos, now, red, audioLevel, beatPulse) {
  let targetEchoCenter = ln.activeCenter;
  if (item.aboveIndex >= 0 && lines[item.aboveIndex]) {
    const aboveLn = ensureLineLayout(trackId, item.aboveIndex, lines[item.aboveIndex]);
    const vp = computeVerticalPositions(aboveLn.blockH, ln.blockH, H, minDim, band);
    targetEchoCenter = vp.echoCenter + item.extraSinkFrac * H * 0.045 * bandScale(band, H);
  } else if (item.role === "gap-exit") {
    targetEchoCenter = ln.activeCenter + item.extraSinkFrac * H * 0.08;
  }

  const dyBlock = targetEchoCenter - ln.activeCenter;
  const isActive = item.role === "active";
  const isEcho = item.role === "echo" || item.role === "echo-exit";
  // cascade_echo: the line just sung settles at this opacity (0 = it fades out as it sinks)
  const itemOp = isEcho ? Math.min(0.6, item.opacity * echoGain) : item.opacity;
  const showUnderline = opt.underline !== "off";

  // Find latest started word index in this line so sung words step brightness subtly by age.
  let latestWordIdx = -1;
  for (let i = 0; i < ln.timings.length; i++) {
    if (pos >= ln.timings[i].start_ms) latestWordIdx = i;
    else break;
  }

  let rowSpSum = 0;
  const numRows = ln.rows.length || 1;

  for (const r of ln.rows) {
    let sp = 0;
    if (item.role === "echo" || item.role === "echo-exit") {
      sp = red ? 1 : rowExitProgress(pos, item.exitAt, r.rIdx, false);
    } else if (item.role === "gap-exit") {
      sp = red ? 0 : rowExitProgress(pos, item.exitAt, r.rIdx, false);
    }
    const spClamped = clamp01(sp);
    rowSpSum += spClamped;

    // Row position & scale in .line-local space (active -> compact 0.55x echo).
    const echoRx = ln.blockW * 0.5 + ECHO_SCALE * (r.rx0 - ln.blockW * 0.5);
    const echoRy = ln.blockH * 0.5 + dyBlock + ECHO_SCALE * (r.ry0 - ln.blockH * 0.5);
    let rX = r.rx0;
    let rY = r.ry0;
    let rSc = 1;
    let rRotX = 0;
    let rOp = item.role === "active" || item.role === "gap-exit" ? itemOp : 1;
    let rBlur = 0;

    if (item.role === "echo" || item.role === "echo-exit") {
      const scaleT = Math.pow(spClamped, 0.5);
      rX = lerp(r.rx0, echoRx, sp);
      rY = lerp(r.ry0, echoRy, sp);
      rSc = lerp(1, ECHO_SCALE, scaleT);
      rRotX = red ? 0 : -15 * moveGain * Math.sin(Math.PI * spClamped);
      // Row stays at full brightness until its own staggered departure begins.
      rOp = spClamped <= 0.001 ? 1 : lerp(1, itemOp, spClamped);
      rBlur = red ? 0 : ln.echoBlurPx * spClamped;
    } else if (item.role === "gap-exit") {
      rY = r.ry0 + dyBlock * spClamped;
      rSc = lerp(1, 0.85, item.extraSinkFrac);
      rRotX = red ? 0 : -10 * moveGain * Math.sin(Math.PI * spClamped * 0.5);
      rOp = itemOp;
    }

    const rTf =
      Math.abs(rRotX) > 0.05 || Math.abs(rSc - 1) > 0.0005
        ? `translate3d(${rX.toFixed(1)}px,${rY.toFixed(1)}px,0) rotateX(${rRotX.toFixed(2)}deg) scale(${rSc.toFixed(4)})`
        : `translate3d(${rX.toFixed(1)}px,${rY.toFixed(1)}px,0)`;
    const rOpStr = rOp <= 0.002 ? "0" : rOp >= 0.999 ? "1" : rOp.toFixed(3);
    const rFlStr = rBlur > 0.15 ? `blur(${rBlur.toFixed(2)}px)` : "";

    setStyle(r, "rTf", r.el, "transform", rTf);
    setStyle(r, "rOp", r.el, "opacity", rOpStr);
    setStyle(r, "rFl", r.el, "filter", rFlStr);

    // Underline trace, bright head, completion shimmer, and landing ripples.
    if (showUnderline) {
    const frac = underlineProgressForRow(r.rowWords, r.width, pos);
    const uTf = `scaleX(${frac.toFixed(4)})`;
    const traceOp = isActive ? (spClamped > 0.01 ? 0.45 : 0.48) : 0.42;
    setStyle(r, "uTf", r.uTrace, "transform", uTf);
    setStyle(r, "uOp", r.uTrace, "opacity", traceOp.toFixed(3));

    const headX = frac * r.width;
    const headFadeIn = clamp01((frac * r.width) / Math.max(1, ln.fs * 0.22));
    const headFadeOut = frac >= 1 ? 1 - clamp01((pos - r.endMs) / 160) : 1;
    const headBright = isActive && !red && !STILL ? 0.76 + 0.24 * audioLevel : 0.86;
    const headOp = isActive && frac > 0.002 ? headFadeIn * headFadeOut * headBright : 0;
    const headTf = `translate3d(${headX.toFixed(1)}px,0,0)`;
    setStyle(r, "hTf", r.uHead, "transform", headTf);
    setFade(r, "hOp", r.uHead, headOp <= 0.002 ? "0" : headOp.toFixed(3));

    const shimmerEl = pos - r.endMs;
    if (!red && isActive && shimmerEl > 0 && shimmerEl < SHIMMER_MS) {
      const su = shimmerEl / SHIMMER_MS;
      const sx = lerp(-0.32 * r.width, r.width, su);
      const sOp = clamp01(su / 0.16) * (1 - clamp01((su - 0.62) / 0.38));
      setStyle(r, "sTf", r.uShimmer, "transform", `translate3d(${sx.toFixed(1)}px,0,0)`);
      setFade(r, "sOp", r.uShimmer, sOp.toFixed(3));
    } else {
      setFade(r, "sOp", r.uShimmer, "0");
    }
    }

    // Tokens in this row.
    for (const tok of r.tokens) {
      const t = tok.timing;
      const e = pos - t.start_ms;
      const st = wordEntryState(e, red, wholeLine);
      if (!st.visible) {
        if (wholeLine) {   // still to come: gray, in the place it is sung in
          setStyle(tok, "tf", tok.el, "transform", "");
          setStyle(tok, "fl", tok.el, "filter", "");
          setStyle(tok, "bOp", tok.base, "opacity", "1");
          setStyle(tok, "lOp", tok.lit, "opacity", "0");
          setFade(tok, "gOp", tok.glow, "0");
        }
        setStyle(tok, "op", tok.el, "opacity", wholeLine ? String(AHEAD_OPACITY) : "0");
        setFade(tok, "rOp", tok.ripple, "0");
        continue;
      }

      const rip = wordRippleState(pos, t.start_ms, tok.isLast, red);
      if (rip.active && isActive && showUnderline) {
        setStyle(tok, "rTf", tok.ripple, "transform", `scale(${rip.scaleX.toFixed(3)},${rip.scaleY.toFixed(3)})`);
        setFade(tok, "rOp", tok.ripple, rip.opacity.toFixed(3));
      } else {
        setFade(tok, "rOp", tok.ripple, "0");
      }

      const rowLeaving = spClamped > 0.01;
      const settle = Math.max(wordSettle(pos, t.end_ms, red), rowLeaving ? clamp01(spClamped * 1.4) : 0);
      const emph = isActive && !rowLeaving ? (1 - smoothstep(settle)) * clamp01(e / 85) * moveGain : 0;

      // Sung words step brightness subtly by word age so the eye is led forward.
      const stepsAgo = Math.max(0, latestWordIdx - tok.ti);
      const rawAgeBright = Math.max(0.76, 1 - 0.045 * stepsAgo);
      const ageBright = rowLeaving ? lerp(rawAgeBright, 1, spClamped) : rawAgeBright;
      // cascade_highlight "none": the word is drawn in the plain lyric colour all along
      const bOp = (opt.highlight === "none" ? 1 : Math.min(1, settle * 1.5)) * ageBright;
      const lOp = 1 - settle;

      // On audio.beat the current word's glow flares brightly (never shaking the text).
      const baseGlow = !rowLeaving ? 0.52 * (1 - settle) : 0.52 * (1 - settle) * (1 - spClamped);
      const beatGlow = isActive && !rowLeaving && pos < t.end_ms && !red ? 0.48 * beatPulse : 0;
      const gOp = clamp01((baseGlow + beatGlow) * glowGain);

      const emphSc = red ? 1 : 1 + 0.04 * emph;
      const emphLift = red ? 0 : -0.055 * ln.fs * emph;
      // cascade_movement scales the drop, squash and rebound
      const sx = (1 + (st.sx - 1) * moveGain) * emphSc;
      const sy = (1 + (st.sy - 1) * moveGain) * emphSc;
      const dyPx = st.yEm * moveGain * ln.fs + emphLift;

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
      setFade(tok, "gOp", tok.glow, gOp <= 0.002 ? "0" : gOp.toFixed(3));
    }
  }

  // Block-level 3D tilt (echo tilts further back than the active block).
  const avgSp = rowSpSum / numRows;
  const tlt = blockTilt(now, red);
  const rx = red ? 0 : lerp(tlt.rx, tlt.rx + 7.0, avgSp) * moveGain;
  const ry = red ? 0 : lerp(tlt.ry, tlt.ry * 1.15, avgSp) * moveGain;
  const blockTf = red
    ? `translate3d(${ln.x0.toFixed(1)}px,${ln.activeTop.toFixed(1)}px,0)`
    : `translate3d(${ln.x0.toFixed(1)}px,${ln.activeTop.toFixed(1)}px,0) perspective(120vmin) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;

  setStyle(ln, "elTf", ln.el, "transform", blockTf);
  setStyle(ln, "elOp", ln.el, "opacity", "1");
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
  let y = band.top + (band.bottom - band.top) * 0.42;
  let barW = minDim * 0.22;

  if (idleState.targetLineIndex >= 0 && lines[idleState.targetLineIndex]) {
    const tl = ensureLineLayout(trackId, idleState.targetLineIndex, lines[idleState.targetLineIndex]);
    x = tl.x0 + (tl.rows[0] ? tl.rows[0].rx0 : 0);
    y = tl.activeTop + tl.fs * UNDERLINE_TOP_EM;
    const r0w = tl.rows[0] ? tl.rows[0].width : barW;
    barW = Math.max(minDim * 0.14, Math.min(r0w, minDim * 0.36));
  }

  const breath = STILL || red ? 0.65 : 0.5 + 0.5 * Math.sin(now / 1350);
  const scaleX = STILL || red ? 1 : 0.94 + 0.10 * breath;
  const op = idleState.opacity * (0.32 + 0.24 * breath);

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

// ---------- atmospheric background glow ----------
let lastBgOp = "";
let lastBgTf = "";
function drawBackground(track, now, red, audioLevel, beatPulse, hasAudio) {
  if (!track) {
    if (lastBgOp !== "0") {
      bgGlowEl.style.opacity = "0";
      lastBgOp = "0";
    }
    return;
  }
  let op = 0.52;
  let sc = 1;
  if (!STILL && !red && hasAudio) {
    op = 0.44 + 0.36 * audioLevel + 0.20 * beatPulse;
    sc = 0.96 + 0.07 * audioLevel + 0.045 * beatPulse;
  }
  const opStr = clamp01(op * glowGain).toFixed(3);
  const tfStr = `scale(${sc.toFixed(4)})`;
  if (opStr !== lastBgOp) {
    bgGlowEl.style.opacity = opStr;
    lastBgOp = opStr;
  }
  if (tfStr !== lastBgTf) {
    bgGlowEl.style.transform = tfStr;
    lastBgTf = tfStr;
  }
}

// ---------- polished static card (loading / plain / instrumental / not_found) ----------
let cardCacheKey = "";
let cardOn = false;

function drawCard(track, on, red) {
  if (on && track) {
    const title = String(track.title || "").trim();
    const artist = String(track.artist || "").trim();
    const key = `${track.id}|${title}|${artist}|${W}x${H}|${red ? 1 : 0}`;
    if (key !== cardCacheKey) {
      cardCacheKey = key;
      cardEl.textContent = "";

      const m = viewportMetrics(W, H);
      const words = title.split(/\s+/).filter(Boolean);
      const widths100 = words.map((w) => measureAt100(w));
      const titlePlan = planCascadeRows(widths100, W, H, {
        maxRows: 3,
        maxFs: m.minDim * (m.portrait ? 0.105 : 0.115),
        maxBlockH: Math.min(H * 0.42, (band.bottom - band.top) * 0.8),
      });

      const titleFs = titlePlan.fs;
      const artistStep = titlePlan.rows.length;
      const artistIndent = artist ? Math.min(artistStep * titlePlan.indentPx, m.maxBlockW * 0.32) : 0;
      const maxArtistW = Math.max(1, m.maxBlockW - artistIndent);
      const artistFs = artist
        ? Math.min(titleFs * 0.50, (maxArtistW * REF_FS) / Math.max(1, measureAt100(artist)))
        : 0;
      const artistW = artist ? (measureAt100(artist) * artistFs) / REF_FS : 0;

      const blockW = Math.max(titlePlan.blockW, artist ? artistIndent + artistW : 0);
      const titleH = titlePlan.rows.length ? titlePlan.rows.length * titlePlan.rowPitch : 0;
      const gapY = title && artist ? titleFs * 0.24 : 0;
      const artistH = artist ? artistFs * 1.2 : 0;
      const totalH = titleH + gapY + artistH;

      const blockEl = document.createElement("div");
      blockEl.className = "card-block";
      blockEl.style.width = blockW.toFixed(1) + "px";
      blockEl.style.height = totalH.toFixed(1) + "px";
      const bx = (W - blockW) / 2;
      const by = band.top + (band.bottom - band.top) * 0.45 - totalH / 2;
      blockEl.style.transform = red
        ? `translate3d(${bx.toFixed(1)}px,${by.toFixed(1)}px,0)`
        : `translate3d(${bx.toFixed(1)}px,${by.toFixed(1)}px,0) perspective(120vmin) rotateX(2deg) rotateY(-3deg)`;

      titlePlan.rows.forEach((groupIndices, rIdx) => {
        const text = groupIndices.map((gi) => words[gi]).join(" ");
        const rEl = document.createElement("div");
        rEl.className = "card-row";
        rEl.style.fontSize = titleFs.toFixed(2) + "px";
        rEl.style.left = (rIdx * titlePlan.indentPx).toFixed(1) + "px";
        rEl.style.top = (rIdx * titlePlan.rowPitch).toFixed(1) + "px";

        const glow = document.createElement("span");
        glow.className = "card-title-glow";
        glow.textContent = text;
        const fill = document.createElement("span");
        fill.className = "card-title-fill";
        fill.textContent = text;
        rEl.append(glow, fill);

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

const gate = frameGate();
let driftAt = -1e9;   // performance.now() of the last step of the backdrop's drifting fields
function frame(now) {
  now = now || performance.now();
  // Paused, only slow ambient motion is left (the lyric position stands still): 30 fps is enough.
  gate.setFps(quietCap(!!(ag.playback && ag.playback.playing)));
  if (!gate(now)) return;
  const dt = Math.min(100, Math.max(0, now - lastFrameNow));
  lastFrameNow = now;

  const red = reduced();
  document.documentElement.classList.toggle("reduced", red);

  const track = ag.track;
  applyColors(track);

  const lyr = ag.lyrics;
  // Timed lines, or plain lyrics laid out on an even share of the song: untimed lyrics are read as
  // text, as in every look (shared/lyricstatus.js).
  const lines = timedLines(track, lyr, ag.syncedLines);
  const synced = !!lines;

  const trackKey = (track ? track.id : "") + "|" + (lyr ? `${lyr.track_id}:${lyr.status}` : "");
  if (trackKey !== lastTrackKey) {
    lastTrackKey = trackKey;
    widthCache.clear();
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
    smoothLevel += (targetLevel - smoothLevel) * (1 - Math.exp(-dt / 80));
    beatPulse = Math.max(0, beatPulse - dt / 230);
  } else {
    smoothLevel = 0;
    beatPulse = 0;
  }

  drawBackground(track, now, red, smoothLevel, beatPulse, !!freshAudio);

  for (const ln of lineCache.values()) ln.used = false;

  if (synced) {
    const pos = ag.livePositionMs();
    const state = computeCascadeState(lines, pos, red);
    const visibleSet = new Set();

    for (const item of state.visibleLines) {
      visibleSet.add(item.index);
      const ln = ensureLineLayout(track.id, item.index, lines[item.index]);
      drawLineInstance(ln, item, lines, track.id, pos, now, red, smoothLevel, beatPulse);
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

  drawCard(track, !!track && !synced, red);
  // The status line, so the screen is never blank: with nothing playing, while the lyrics load and
  // when there is none, it says so in the shared wording (shared/lyricstatus.js). A song with lines
  // to draw says nothing here; the lines (and their own idle bob in a gap) are the picture.
  statusLine.set(statusOf({
    connected: ag.connected, track, lyrics: lyr, syncedLines: ag.syncedLines,
  }).text);

  // song card: a new face on a new song, hidden while the big title card shows the song
  if (track !== cardTrack) {
    cardTrack = track;
    song.update(track);
  }
  song.setSuppressed(!!track && !synced);
  if (track) song.setProgress(songProgress(ag.positionMs(), track.duration_ms));

  // The backdrop's drifting colour fields (backdrop.js, below), stepped here on a 30 Hz clock of
  // this view's own: their writes then land in frames the view draws anyway. Driven by a loop of
  // their own they land in other frames, and the screen is drawn twice as often for the same
  // picture (see the top of shared/backdrop.js, and the Album view).
  if (driftDue(now, driftAt)) {
    driftAt = now;
    backLayer.step(now);
  }
}
let cardTrack;

applyOptions(true);
startVisibleLoop(frame);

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

// ---- background behind the view (settings.cascade_background: black, art or color) ----
// Not mountBackdrop (shared/backdrop.js): the colour fields' drift is stepped from this view's own
// frame loop (frame(), above) instead of a second rAF loop, so the page draws one frame per update
// rather than one for the view and one for the backdrop. Same wiring: the setting (or ?bg=), the
// track, playback and reduced motion.
const bdUrlMode = backgroundsFor("cascade").includes(params.get("bg")) ? params.get("bg") : null;
const backLayer = createBackdrop({ still: STILL, stepped: true });
function syncBackLayer() {
  backLayer.update({
    mode: bdUrlMode || backgroundMode(ag.settings, "cascade"),
    track: ag.track,
    reduced: reduced(),
    settings: ag.settings,
    playing: !(ag.playback && ag.playback.playing === false),
  });
}
ag.on("settings", syncBackLayer);
ag.on("track", syncBackLayer);
ag.on("playback", syncBackLayer);
if (mq && mq.addEventListener) mq.addEventListener("change", syncBackLayer);
syncBackLayer();
