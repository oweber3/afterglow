// Pure layout, word-grouping, palette, underline progress, and line-placement helpers.
// Zero DOM dependencies so tests can import and verify every case under Node.

import { lineIndexAt } from "../../shared/timing.js";
import {
  clamp01,
  EARLY_MS,
  ECHO_FADE_MS,
  FADE_MS,
  GAP_FADE_MS,
  ROW_EXIT_STAGGER_MS,
  SINK_DAMPING,
  SINK_STIFFNESS,
  smoothstep,
  spring,
} from "./spring.js";

export const REF_FS = 100;
export const SPACE_EM = 0.26;
export const ROW_PITCH_EM = 1.40;
export const UNDERLINE_TOP_EM = 1.15;
export const MAX_ROWS = 4;
export const ECHO_SCALE = 0.55;
export const ECHO_OPACITY = 0.22;

// Group a line's word timings into real, unbreakable words: consecutive entries
// with no whitespace between them in the line text (e.g. syllables, attached
// punctuation) share a group. Returns [[{ text, ti }]], ti = index into timings.
export function wordGroups(text, timings) {
  const src = String(text || "");
  const groups = [];
  let cur = 0;
  let matchedPrev = false;
  timings.forEach((t, ti) => {
    const at = src.indexOf(t.text, cur);
    const joined = ti > 0 && matchedPrev && at === cur;
    if (at >= 0) {
      cur = at + t.text.length;
      matchedPrev = true;
    } else {
      matchedPrev = false;
    }
    if (joined) groups[groups.length - 1].push({ text: t.text, ti });
    else groups.push([{ text: t.text, ti }]);
  });
  return groups;
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  return (
    "#" +
    [r, g, b]
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function mixColor(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a) return hexB || "#ffffff";
  if (!b) return hexA || "#ffffff";
  const k = clamp01(t);
  return rgbToHex(
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k
  );
}

// Relative perceptual luminance (WCAG) 0..1.
export function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function ensureLuminance(hex, minLum) {
  let out = hex;
  if (!hexToRgb(out)) return "#ffffff";
  for (let i = 0; i < 8 && luminance(out) < minLum; i++) {
    out = mixColor(out, "#ffffff", 0.22);
  }
  return out;
}

// Pick rich gradient, palette, row-tint, and underline colors from track.color and track.palette.
export function pickColors(track) {
  const accent = (track && track.color) || "#ffffff";
  const pal =
    track && Array.isArray(track.palette) && track.palette.length
      ? track.palette
      : [accent];
  const accentLight = mixColor(accent, "#ffffff", 0.50);
  const rawPal1 = pal[1] || accent;
  const rawPal2 = pal[2] || mixColor(accent, "#ffffff", 0.55);
  const pal1 = ensureLuminance(rawPal1, 0.20);
  const pal2 = ensureLuminance(rawPal2, 0.42);

  // Sung words carry a subtle palette tint alternating between palette[2] and palette[1].
  const rowTint0 = mixColor(pal2, "#ffffff", 0.70);
  const rowTint1 = mixColor(pal1, "#ffffff", 0.74);

  // Pick the brightest distinct secondary palette entry for legacy callers / rule accents.
  const secondary = pal.slice(1).filter((c) => c && c.toLowerCase() !== accent.toLowerCase());
  const candidates = secondary.length ? secondary : pal;
  let underline = candidates[0] || accent;
  let bestLum = luminance(underline);
  for (const c of candidates) {
    const l = luminance(c);
    if (l > bestLum) {
      bestLum = l;
      underline = c;
    }
  }

  return { accent, accentLight, pal1, pal2, rowTint0, rowTint1, underline };
}

// Layout parameters derived from viewport dimensions (no fixed px constants).
export function viewportMetrics(W, H) {
  const minDim = Math.min(W, H);
  const portrait = H > W;
  return {
    W,
    H,
    minDim,
    portrait,
    indentEm: portrait ? 0.90 : 0.96,
    maxFs: minDim * (portrait ? 0.145 : 0.165),
    maxBlockW: W * (portrait ? 0.87 : 0.80),
    maxBlockH: H * (portrait ? 0.43 : 0.44),
    preferredBlockW: W * (portrait ? 0.84 : 0.75),
  };
}

// Solve contiguous partition of `groupWidths100` into `n` non-empty rows.
// Pass 1 minimizes max_r(r * indent100 + rowW(r)) (exact minimax -> largest font size).
// Pass 2 minimizes variance in row widths while avoiding 1-word rows when multi-word fits.
function bestSplitForRows(groupWidths100, space100, indent100, n, widthCap100, portrait) {
  const G = groupWidths100.length;
  const pref = new Array(G + 1).fill(0);
  for (let i = 0; i < G; i++) pref[i + 1] = pref[i] + groupWidths100[i];

  const rowW = (i, j) => pref[j] - pref[i] + space100 * (j - i - 1);

  if (n === 1) {
    const w = rowW(0, G);
    return {
      rows: [Array.from({ length: G }, (_, k) => k)],
      rowWidths100: [w],
      blockW100: w,
    };
  }

  // Pass 1: minimax right edge M = min possible max_r(r * indent100 + rowW(r)).
  const INF = 1e18;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(G + 1).fill(INF));
  dp[0][0] = 0;
  for (let r = 1; r <= n; r++) {
    const off = (r - 1) * indent100;
    for (let j = r; j <= G - (n - r); j++) {
      let best = INF;
      for (let i = r - 1; i < j; i++) {
        const prev = dp[r - 1][i];
        if (prev >= INF) continue;
        const val = Math.max(prev, off + rowW(i, j));
        if (val < best) best = val;
      }
      dp[r][j] = best;
    }
  }
  const minBlockW = dp[n][G];
  const cap = Math.max(minBlockW * 1.002, Math.min(widthCap100, minBlockW * 1.18));

  // Pass 2: balance row widths while staying under `cap` and avoiding short 1-word rows.
  const avgRowW = (pref[G] + space100 * Math.max(0, G - n)) / n;
  const dp2 = Array.from({ length: n + 1 }, () => new Float64Array(G + 1).fill(INF));
  const cut = Array.from({ length: n + 1 }, () => new Int32Array(G + 1).fill(-1));
  dp2[0][0] = 0;
  for (let r = 1; r <= n; r++) {
    const off = (r - 1) * indent100;
    for (let j = r; j <= G - (n - r); j++) {
      let best = INF;
      let bestI = -1;
      for (let i = r - 1; i < j; i++) {
        const prev = dp2[r - 1][i];
        if (prev >= INF) continue;
        const w = rowW(i, j);
        if (off + w > cap) continue;
        const diff = w - avgRowW;
        const isShortSingle = j - i === 1 && w < (portrait ? 540 : 420) && G >= n * 2;
        const orphanPen = isShortSingle ? avgRowW * avgRowW * 0.45 : 0;
        const cost = prev + diff * diff + orphanPen;
        if (cost < best) {
          best = cost;
          bestI = i;
        }
      }
      dp2[r][j] = best;
      cut[r][j] = bestI;
    }
  }

  if (cut[n][G] < 0) {
    let curJ = G;
    const rows = new Array(n);
    const rowWidths100 = new Array(n);
    for (let r = n; r >= 1; r--) {
      const off = (r - 1) * indent100;
      let chosen = r - 1;
      for (let i = r - 1; i < curJ; i++) {
        if (Math.max(dp[r - 1][i], off + rowW(i, curJ)) <= minBlockW * 1.0001) {
          chosen = i;
          break;
        }
      }
      rows[r - 1] = Array.from({ length: curJ - chosen }, (_, k) => chosen + k);
      rowWidths100[r - 1] = rowW(chosen, curJ);
      curJ = chosen;
    }
    const blockW100 = Math.max(...rowWidths100.map((w, r) => r * indent100 + w));
    return { rows, rowWidths100, blockW100 };
  }

  const rows = new Array(n);
  const rowWidths100 = new Array(n);
  let curJ = G;
  for (let r = n; r >= 1; r--) {
    const i = cut[r][curJ];
    rows[r - 1] = Array.from({ length: curJ - i }, (_, k) => i + k);
    rowWidths100[r - 1] = rowW(i, curJ);
    curJ = i;
  }
  const blockW100 = Math.max(...rowWidths100.map((w, r) => r * indent100 + w));
  return { rows, rowWidths100, blockW100 };
}

// Plan a cascade layout for `groupWidths100` (each real word's width at 100 px).
// Guarantees 1..4 rows, never clips horizontally or vertically, targets 70-80% width
// in landscape and 82-88% in portrait, and prefers 2-3 words/row in portrait.
export function planCascadeRows(groupWidths100, W, H, opts = {}) {
  const G = groupWidths100.length;
  const m = viewportMetrics(W, H);
  const maxRowsLimit = opts.maxRows ? Math.min(MAX_ROWS, opts.maxRows) : MAX_ROWS;
  const maxFs = opts.maxFs || m.maxFs;
  const maxBlockW = opts.maxBlockW || m.maxBlockW;
  const maxBlockH = opts.maxBlockH || m.maxBlockH;
  // opts.indentEm: the step between rows (0 = rows start together, for lyrics_align left/center)
  const indentEm = typeof opts.indentEm === "number" ? opts.indentEm : m.indentEm;
  const indent100 = indentEm * REF_FS;
  const space100 = SPACE_EM * REF_FS;
  // opts.rowPitchEm: distance between rows in em (cascade_spacing), default ROW_PITCH_EM
  const pitchEm = typeof opts.rowPitchEm === "number" && opts.rowPitchEm > 0 ? opts.rowPitchEm : ROW_PITCH_EM;
  const widthCapAtMaxFs = (maxBlockW * REF_FS) / Math.max(1, maxFs);

  if (G === 0) {
    return {
      rows: [],
      fs: maxFs,
      indentPx: indentEm * maxFs,
      rowPitch: pitchEm * maxFs,
      blockW: 0,
      blockH: 0,
      x0: W / 2,
      rowWidths: [],
    };
  }

  const upperN = Math.min(maxRowsLimit, G);
  let best = null;

  for (let n = 1; n <= upperN; n++) {
    const split = bestSplitForRows(groupWidths100, space100, indent100, n, widthCapAtMaxFs, m.portrait);
    // the last row needs only its own height (the underline sits inside ROW_PITCH_EM)
    const blockH100 = ((n - 1) * pitchEm + ROW_PITCH_EM) * REF_FS;
    const fsW = (maxBlockW * REF_FS) / Math.max(1, split.blockW100);
    const fsH = (maxBlockH * REF_FS) / Math.max(1, blockH100);
    const fs = Math.min(maxFs, fsW, fsH);

    const renderedRowWidths = split.rowWidths100.map((w) => (w * fs) / REF_FS);
    const blockW = (split.blockW100 * fs) / REF_FS;

    // Count avoidable single-word rows (when the word is not unusually long).
    let singleWordShortRows = 0;
    if (G >= 3 || (m.portrait && G >= 2)) {
      for (const r of split.rows) {
        if (r.length === 1 && groupWidths100[r[0]] < 560) {
          singleWordShortRows++;
        }
      }
    }

    // Score balances readable type size, cascade row count, and block width coverage.
    let score = fs;
    if (m.portrait) {
      // Portrait prefers 2-3 words per row over 1-word rows unless words are long.
      score *= 1 - 0.14 * singleWordShortRows;
      // Reward reaching 80-88% of portrait width and avoiding a single crammed row on 4+ word lines.
      const fillRatio = clamp01(blockW / maxBlockW);
      score *= 0.92 + 0.08 * fillRatio;
      if (n === 1 && G >= 4) score *= 0.82;
      if (n >= 2 && singleWordShortRows === 0) score *= 1.12;
    } else {
      // Landscape: short 1-2 word lines look great in 1 row; 3+ words look great in 2-3 stair rows.
      if (G >= 4 && n === 1) score *= 0.86;
      if (G >= 3 && n === 2) score *= 1.06;
      if (G >= 6 && n === 3) score *= 1.04;
      score *= 1 - 0.06 * singleWordShortRows;
    }

    if (!best || score > best.score + 1e-6) {
      best = {
        score,
        rows: split.rows,
        fs,
        indentPx: indentEm * fs,
        rowPitch: pitchEm * fs,
        blockW,
        blockH: (blockH100 * fs) / REF_FS,
        rowWidths: renderedRowWidths,
      };
    }
  }

  best.x0 = (W - best.blockW) / 2;
  return best;
}

// Top of the shared player bar (web/shared/controlbar.js: bottom 4vh, a 6.2vmin play disc
// clamped to 42..92 px, 0.9vmin padding clamped to 6..14 px). Lyrics keep clear of it even
// while it is hidden, so nothing jumps when the pointer moves.
export function playerBarTop(W, H) {
  const minDim = Math.min(W, H);
  const clamp = (lo, v, hi) => Math.max(lo, Math.min(hi, v));
  return H * 0.96 - clamp(42, minDim * 0.062, 92) - 2 * clamp(6, minDim * 0.009, 14);
}

// The vertical band the lyrics may use: below the song card (cardBottom px, 0 when the card is
// off or not at the top) and above the player bar.
export function lyricsBand(W, H, cardBottom = 0) {
  const minDim = Math.min(W, H);
  const top = cardBottom > 0 ? cardBottom + minDim * 0.022 : H * 0.06;
  const bottom = Math.min(H * 0.955, playerBarTop(W, H) - minDim * 0.02);
  return { top, bottom: Math.max(bottom, top + H * 0.3) };
}

// The default band (no card, no bar) and how much of it the given band keeps (used to shrink
// the block height limit so active + echo still fit).
const DEFAULT_TOP = 0.06;
const DEFAULT_BOTTOM = 0.955;
export function bandScale(band, H) {
  if (!band) return 1;
  return Math.min(1, (band.bottom - band.top) / ((DEFAULT_BOTTOM - DEFAULT_TOP) * H));
}

// Compute active center Y (~44% of the band) and echo center Y (~0.55x scale)
// so active and echo blocks never collide and leave comfortable space between them.
// band: { top, bottom } in px (lyricsBand); default 6%..95.5% of H.
export function computeVerticalPositions(curBlockH, prevBlockH, H, minDim, band = null) {
  const safeTop = band ? band.top : H * DEFAULT_TOP;
  const safeBottom = band ? band.bottom : H * DEFAULT_BOTTOM;
  const Hb = Math.max(1, safeBottom - safeTop);
  const k = Hb / ((DEFAULT_BOTTOM - DEFAULT_TOP) * H);   // 1 for the default band
  const activeCenter = safeTop + Hb * ((0.44 - DEFAULT_TOP) / (DEFAULT_BOTTOM - DEFAULT_TOP));
  const maxActiveTop = (blockH) => safeTop + Hb * ((0.56 - DEFAULT_TOP) / (DEFAULT_BOTTOM - DEFAULT_TOP)) - blockH / 2;
  const activeTop = Math.max(safeTop, Math.min(activeCenter - curBlockH / 2, maxActiveTop(curBlockH)));
  const actualActiveCenter = activeTop + curBlockH / 2;
  const activeBottom = activeTop + curBlockH;

  if (!(prevBlockH > 0)) {
    return { activeTop, activeCenter: actualActiveCenter, echoCenter: actualActiveCenter };
  }

  const gap = Math.max(H * 0.052, minDim * 0.042) * k;
  const minSinkDy = H * 0.24 * k;
  const prevActiveTop = Math.max(safeTop, Math.min(activeCenter - prevBlockH / 2, maxActiveTop(prevBlockH)));
  const prevActiveCenter = prevActiveTop + prevBlockH / 2;
  const echoHalfH = 0.5 * ECHO_SCALE * prevBlockH;

  const minEchoFromActive = activeBottom + gap + echoHalfH;
  const minEchoFromSelf = prevActiveCenter + minSinkDy;
  const maxEchoCenter = safeBottom - echoHalfH;
  const echoCenter = Math.min(maxEchoCenter, Math.max(minEchoFromActive, minEchoFromSelf));

  return { activeTop, activeCenter: actualActiveCenter, echoCenter };
}

// Compute underline progress (0..1 of rowWidth) for a single row from word timings.
// rowWords: [{ left, right, start_ms, end_ms }] in row-local px.
export function underlineProgressForRow(rowWords, rowWidth, posMs) {
  if (!(rowWidth > 0) || !rowWords || !rowWords.length) return 0;
  if (posMs <= rowWords[0].start_ms) return 0;
  const last = rowWords[rowWords.length - 1];
  if (posMs >= last.end_ms) return 1;

  for (let j = 0; j < rowWords.length; j++) {
    const w = rowWords[j];
    const prevRight = j === 0 ? 0 : rowWords[j - 1].right;
    if (posMs < w.start_ms) {
      return clamp01(prevRight / rowWidth);
    }
    if (posMs < w.end_ms) {
      const u = clamp01((posMs - w.start_ms) / Math.max(1, w.end_ms - w.start_ms));
      return clamp01((prevRight + (w.right - prevRight) * u) / rowWidth);
    }
  }
  return 1;
}

export const isSungLine = (line) => !!(line && line.text && line.text.trim());

export function nextSungFrom(lines, startIdx) {
  for (let i = Math.max(0, startIdx); i < lines.length; i++) {
    if (isSungLine(lines[i])) return i;
  }
  return -1;
}

export function prevSungBefore(lines, endIdx) {
  for (let i = Math.min(lines.length - 1, endIdx - 1); i >= 0; i--) {
    if (isSungLine(lines[i])) return i;
  }
  return -1;
}

export function exitStartFor(lines, k, red = false) {
  const line = lines[k];
  if (k + 1 < lines.length && isSungLine(lines[k + 1])) {
    const lead = red ? 150 : EARLY_MS;
    const span = Math.max(0, lines[k + 1].start_ms - line.start_ms);
    return Math.max(line.start_ms + Math.min(lead, span * 0.5), lines[k + 1].start_ms - lead);
  }
  return line.end_ms;
}

// Per-row sink progress for a leaving line (top row leaves first, staggered by ROW_EXIT_STAGGER_MS).
export function rowExitProgress(posMs, exitAt, rowIdx, red = false) {
  if (red) return 1;
  const elapsed = posMs - (exitAt + rowIdx * ROW_EXIT_STAGGER_MS);
  if (elapsed <= 0) return 0;
  return spring(elapsed, SINK_STIFFNESS, SINK_DAMPING);
}

// Pure lyric-driven state machine for all visible lines and the idle breathing line.
// Returns {
//   visibleLines: [{ index, role, exitAt, sinkBaseMs, rowSinking, opacity, extraSinkFrac,
//                    aboveIndex, exitProgress }],
//   idle: { visible, opacity, targetLineIndex }
// }.
export function computeCascadeState(lines, posMs, red = false) {
  if (!lines || !lines.length) {
    return { visibleLines: [], idle: { visible: false, opacity: 0, targetLineIndex: -1 } };
  }

  const curIdx = lineIndexAt(lines, posMs);

  // Before the first line: show only the idle breathing line at the first sung line's start.
  if (curIdx < 0) {
    const nextIdx = nextSungFrom(lines, 0);
    if (nextIdx < 0) {
      return { visibleLines: [], idle: { visible: true, opacity: 1, targetLineIndex: -1 } };
    }
    const lead = red ? FADE_MS : 140;
    const op = clamp01((lines[nextIdx].start_ms - posMs) / lead);
    return {
      visibleLines: [],
      idle: { visible: op > 0.002, opacity: op, targetLineIndex: nextIdx },
    };
  }

  // Inside an empty gap line: previous line fades out quickly; only the idle line stays.
  if (!isSungLine(lines[curIdx])) {
    const gapLine = lines[curIdx];
    const nextIdx = nextSungFrom(lines, curIdx + 1);
    const prevIdx = prevSungBefore(lines, curIdx);
    const visibleLines = [];

    if (prevIdx === curIdx - 1) {
      const f = posMs - gapLine.start_ms;
      const fadeDur = red ? FADE_MS : GAP_FADE_MS;
      if (f >= 0 && f < fadeDur) {
        const u = clamp01(f / fadeDur);
        visibleLines.push({
          index: prevIdx,
          role: "gap-exit",
          exitAt: gapLine.start_ms,
          sinkElapsedMs: f,
          opacity: 1 - u,
          extraSinkFrac: red ? 0 : u,
          aboveIndex: -1,
          exitProgress: u,
        });
        if (prevIdx - 1 >= 0 && isSungLine(lines[prevIdx - 1])) {
          const echoOp = ECHO_OPACITY * (1 - clamp01(f / (red ? FADE_MS : ECHO_FADE_MS)));
          if (echoOp > 0.002) {
            visibleLines.push({
              index: prevIdx - 1,
              role: "echo-exit",
              exitAt: gapLine.start_ms,
              sinkElapsedMs: 1e6,
              opacity: echoOp,
              extraSinkFrac: red ? 0 : clamp01(f / ECHO_FADE_MS),
              aboveIndex: prevIdx,
              exitProgress: 1,
            });
          }
        }
      }
    }

    const idleIn = clamp01((posMs - (gapLine.start_ms + (red ? 40 : 80))) / (red ? FADE_MS : 200));
    const idleOut = nextIdx >= 0 ? clamp01((lines[nextIdx].start_ms - posMs) / (red ? FADE_MS : 140)) : 1;
    const idleOp = idleIn * idleOut;
    return {
      visibleLines,
      idle: { visible: idleOp > 0.002, opacity: idleOp, targetLineIndex: nextIdx },
    };
  }

  // Active sung line k.
  const k = curIdx;
  const hasEcho = k - 1 >= 0 && isSungLine(lines[k - 1]);
  const hasNextSung = k + 1 < lines.length && isSungLine(lines[k + 1]);
  const exitAt = hasNextSung ? exitStartFor(lines, k, red) : Infinity;
  const visibleLines = [];

  if (posMs < exitAt) {
    if (hasEcho) {
      const prevExitAt = exitStartFor(lines, k - 1, red);
      const lineSpan = Math.max(1, (hasNextSung ? exitAt : lines[k].end_ms) - lines[k].start_ms);
      // Echo stays at ECHO_OPACITY through the middle of line k, then sinks further & fades out
      // cleanly as line k completes (reaching 0 right before exitAt).
      const uLine = clamp01((posMs - lines[k].start_ms) / lineSpan);
      const tailFade = hasNextSung ? smoothstep((uLine - 0.58) / 0.40) : 0;

      if (red) {
        const echoIn = clamp01((posMs - (lines[k].start_ms - 30)) / FADE_MS);
        const echoOp = ECHO_OPACITY * echoIn * (1 - tailFade);
        if (echoOp > 0.002) {
          visibleLines.push({
            index: k - 1,
            role: "echo",
            exitAt: prevExitAt,
            sinkElapsedMs: 1e6,
            opacity: echoOp,
            extraSinkFrac: 0,
            aboveIndex: k,
            exitProgress: 1,
          });
        }
      } else {
        const eSink = posMs - prevExitAt;
        const echoOp = ECHO_OPACITY * (1 - tailFade);
        if (echoOp > 0.002) {
          visibleLines.push({
            index: k - 1,
            role: "echo",
            exitAt: prevExitAt,
            sinkElapsedMs: eSink,
            opacity: echoOp,
            extraSinkFrac: tailFade,
            aboveIndex: k,
            exitProgress: clamp01(eSink / 95),
          });
        }
      }
    }

    visibleLines.push({
      index: k,
      role: "active",
      exitAt: Infinity,
      sinkElapsedMs: -1,
      opacity: 1,
      extraSinkFrac: 0,
      aboveIndex: -1,
      exitProgress: 0,
    });
  } else {
    // Early staggered exit window shortly before k + 1 begins.
    const f = posMs - exitAt;
    if (red) {
      const u = clamp01(f / FADE_MS);
      const op = 1 - u;
      if (op > 0.002) {
        visibleLines.push({
          index: k,
          role: "active",
          exitAt: Infinity,
          sinkElapsedMs: -1,
          opacity: op,
          extraSinkFrac: 0,
          aboveIndex: -1,
          exitProgress: 0,
        });
      } else {
        const echoStart = exitAt + FADE_MS;
        const echoOp = ECHO_OPACITY * clamp01((posMs - echoStart) / FADE_MS);
        if (echoOp > 0.002) {
          visibleLines.push({
            index: k,
            role: "echo",
            exitAt,
            sinkElapsedMs: 1e6,
            opacity: echoOp,
            extraSinkFrac: 0,
            aboveIndex: k + 1,
            exitProgress: 1,
          });
        }
      }
    } else {
      visibleLines.push({
        index: k,
        role: "echo",
        exitAt,
        sinkElapsedMs: f,
        opacity: ECHO_OPACITY,
        extraSinkFrac: 0,
        aboveIndex: k + 1,
        exitProgress: clamp01(f / 95),
      });
    }
  }

  return { visibleLines, idle: { visible: false, opacity: 0, targetLineIndex: -1 } };
}
