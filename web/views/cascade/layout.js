// Pure layout, word-grouping, palette, underline progress, and line-placement helpers.
// Zero DOM dependencies so tests can import and verify every case under Node.

import { lineIndexAt } from "../../shared/timing.js";
import {
  clamp01,
  EARLY_MS,
  ECHO_FADE_MS,
  ECHO_LEAD_MS,
  FADE_MS,
  GAP_FADE_MS,
  SINK_DAMPING,
  SINK_STIFFNESS,
  spring,
} from "./spring.js";

export const REF_FS = 100;
export const SPACE_EM = 0.26;
export const ROW_PITCH_EM = 1.40;
export const UNDERLINE_TOP_EM = 1.15;
export const MAX_ROWS = 4;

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

// Pick colors from track.color and track.palette.
// Returns { accent, underline } where `underline` is a track.palette color visible
// on pure black even at 25% echo opacity.
export function pickColors(track) {
  const accent = (track && track.color) || "#ffffff";
  const pal = (track && Array.isArray(track.palette) && track.palette.length)
    ? track.palette
    : [accent];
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
  return { accent, underline };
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
    indentEm: portrait ? 0.54 : 0.72,
    maxFs: minDim * (portrait ? 0.112 : 0.115),
    maxBlockW: W * (portrait ? 0.84 : 0.82),
    maxBlockH: H * 0.40,
    // Comfortable single-row width target at maxFs; wider lines split into stair steps.
    preferredRowW: W * (portrait ? 0.62 : 0.58),
  };
}

// Solve contiguous partition of `groupWidths100` into `n` non-empty rows.
// Pass 1 minimizes max_r(r * indent100 + rowW(r)) (exact minimax -> largest font size).
// Pass 2 minimizes variance in row widths subject to keeping that same font size.
function bestSplitForRows(groupWidths100, space100, indent100, n, widthCap100) {
  const G = groupWidths100.length;
  const pref = new Array(G + 1).fill(0);
  for (let i = 0; i < G; i++) pref[i + 1] = pref[i] + groupWidths100[i];

  const rowW = (i, j) => (pref[j] - pref[i]) + space100 * (j - i - 1);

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

  // Pass 2: balance row widths while staying under `cap` (and avoiding 1-char crumbs when balanced fits).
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
        // Mildly prefer descending or balanced stair-step (slightly discourage trailing orphan growth).
        const cost = prev + diff * diff + (j - i === 1 && w < avgRowW * 0.35 ? avgRowW * avgRowW * 0.2 : 0);
        if (cost < best) {
          best = cost;
          bestI = i;
        }
      }
      dp2[r][j] = best;
      cut[r][j] = bestI;
    }
  }

  // Fallback to pure minimax trace if numerical rounding blocked Pass 2.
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
// Guarantees 1..4 rows, never clips horizontally or vertically, and adapts to
// portrait (more, shorter rows) vs landscape.
export function planCascadeRows(groupWidths100, W, H, opts = {}) {
  const G = groupWidths100.length;
  const m = viewportMetrics(W, H);
  const maxRowsLimit = opts.maxRows ? Math.min(MAX_ROWS, opts.maxRows) : MAX_ROWS;
  const maxFs = opts.maxFs || m.maxFs;
  const maxBlockW = opts.maxBlockW || m.maxBlockW;
  const maxBlockH = opts.maxBlockH || m.maxBlockH;
  const indent100 = m.indentEm * REF_FS;
  const space100 = SPACE_EM * REF_FS;
  const widthCapAtMaxFs = (maxBlockW * REF_FS) / Math.max(1, maxFs);

  if (G === 0) {
    return {
      rows: [],
      fs: maxFs,
      indentPx: m.indentEm * maxFs,
      rowPitch: ROW_PITCH_EM * maxFs,
      blockW: 0,
      blockH: 0,
      x0: W / 2,
      rowWidths: [],
    };
  }

  const upperN = Math.min(maxRowsLimit, G);
  let best = null;

  for (let n = 1; n <= upperN; n++) {
    const split = bestSplitForRows(groupWidths100, space100, indent100, n, widthCapAtMaxFs);
    const blockH100 = n * ROW_PITCH_EM * REF_FS;
    const fsW = (maxBlockW * REF_FS) / Math.max(1, split.blockW100);
    const fsH = (maxBlockH * REF_FS) / Math.max(1, blockH100);
    const fs = Math.min(maxFs, fsW, fsH);

    const renderedRowWidths = split.rowWidths100.map((w) => (w * fs) / REF_FS);
    const widestRow = Math.max(...renderedRowWidths);

    // Score prefers maximum readable font size; when tied (both hit maxFs),
    // penalize overly wide single rows and in portrait reward breaking into
    // shorter stair-step rows, while keeping short 1-2 word lines compact.
    const widePenalty = widestRow > m.preferredRowW
      ? (widestRow - m.preferredRowW) / Math.max(1, W)
      : 0;
    let stairBonus = 0;
    if (m.portrait) {
      // Portrait favors more, shorter rows when type size stays high.
      stairBonus = (n - 1) * 0.035;
    } else if (G >= 4 && n >= 2 && widestRow <= m.preferredRowW) {
      // Landscape favors a gentle 2-3 row cascade over one very wide flat row.
      stairBonus = n === 2 ? 0.03 : n === 3 ? 0.022 : 0.008;
    }
    const score = fs * (1 + stairBonus - widePenalty * 0.25);

    if (!best || score > best.score + 1e-6) {
      best = {
        score,
        rows: split.rows,
        fs,
        indentPx: m.indentEm * fs,
        rowPitch: ROW_PITCH_EM * fs,
        blockW: (split.blockW100 * fs) / REF_FS,
        blockH: (blockH100 * fs) / REF_FS,
        rowWidths: renderedRowWidths,
      };
    }
  }

  best.x0 = (W - best.blockW) / 2;
  return best;
}

// Compute active center Y and echo center Y so active and echo blocks never collide.
export function computeVerticalPositions(curBlockH, prevBlockH, H, minDim) {
  const safeTop = H * 0.06;
  const safeBottom = H * 0.95;
  const activeCenter = H * 0.36;
  const activeTop = Math.max(safeTop, activeCenter - curBlockH / 2);
  const actualActiveCenter = activeTop + curBlockH / 2;
  const activeBottom = activeTop + curBlockH;

  if (!(prevBlockH > 0)) {
    return { activeTop, activeCenter: actualActiveCenter, echoCenter: actualActiveCenter };
  }

  const gap = Math.max(H * 0.045, minDim * 0.032);
  const minSinkDy = H * 0.20;
  const prevActiveTop = Math.max(safeTop, activeCenter - prevBlockH / 2);
  const prevActiveCenter = prevActiveTop + prevBlockH / 2;
  const echoHalfH = 0.4 * prevBlockH; // scale 0.8 -> half height is 0.4 * full height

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

// Pure lyric-driven state machine for all visible lines and the idle breathing line.
// Returns { visibleLines: [{ index, role, sinkT, opacity, scale, driftFrac, aboveIndex }],
//           idle: { visible, opacity, targetLineIndex } }.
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
        const sinkT = red ? 0 : spring(f, SINK_STIFFNESS, SINK_DAMPING);
        visibleLines.push({
          index: prevIdx,
          role: "gap-exit",
          sinkT,
          opacity: 1 - u,
          scale: red ? 1 : 1 - 0.14 * u,
          driftFrac: red ? 0 : u,
          aboveIndex: -1,
        });
        if (prevIdx - 1 >= 0 && isSungLine(lines[prevIdx - 1])) {
          const echoOp = 0.25 * (1 - clamp01(f / (red ? FADE_MS : ECHO_FADE_MS)));
          if (echoOp > 0.002) {
            visibleLines.push({
              index: prevIdx - 1,
              role: "echo-exit",
              sinkT: 1,
              opacity: echoOp,
              scale: 0.8,
              driftFrac: red ? 0 : clamp01(f / ECHO_FADE_MS),
              aboveIndex: prevIdx,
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
      if (k - 2 >= 0 && isSungLine(lines[k - 2])) {
        const fadeDur = red ? FADE_MS : ECHO_FADE_MS;
        const fadeStart = red
          ? exitStartFor(lines, k - 1, true)
          : Math.max(lines[k - 1].start_ms, exitStartFor(lines, k - 1, false) - ECHO_LEAD_MS);
        const f = posMs - fadeStart;
        if (f >= 0 && f < fadeDur) {
          const u = clamp01(f / fadeDur);
          const op2 = 0.25 * (1 - u);
          if (op2 > 0.002) {
            visibleLines.push({
              index: k - 2,
              role: "echo-exit",
              sinkT: 1,
              opacity: op2,
              scale: red ? 0.8 : 0.8 * (1 - 0.08 * u),
              driftFrac: red ? 0 : u,
              aboveIndex: k - 1,
              exitProgress: 1,
            });
          }
        }
      }

      const prevExitAt = exitStartFor(lines, k - 1, red);
      const echoStartFade = hasNextSung && !red ? Math.max(lines[k].start_ms, exitAt - ECHO_LEAD_MS) : Infinity;

      if (red) {
        const echoOp = 0.25 * clamp01((posMs - (lines[k].start_ms - 30)) / FADE_MS);
        if (echoOp > 0.002) {
          visibleLines.push({
            index: k - 1,
            role: "echo",
            sinkT: 1,
            opacity: echoOp,
            scale: 0.8,
            driftFrac: 0,
            aboveIndex: k,
            exitProgress: 1,
          });
        }
      } else if (posMs >= echoStartFade) {
        const u = clamp01((posMs - echoStartFade) / ECHO_FADE_MS);
        const op = 0.25 * (1 - u);
        if (op > 0.002) {
          visibleLines.push({
            index: k - 1,
            role: "echo-exit",
            sinkT: 1,
            opacity: op,
            scale: 0.8 * (1 - 0.08 * u),
            driftFrac: u,
            aboveIndex: k,
            exitProgress: 1,
          });
        }
      } else {
        const eSink = posMs - prevExitAt;
        const sp = spring(eSink, SINK_STIFFNESS, SINK_DAMPING);
        const tNorm = clamp01(sp);
        visibleLines.push({
          index: k - 1,
          role: "echo",
          sinkT: sp,
          opacity: 1 - 0.75 * tNorm,
          scale: 1 - 0.2 * sp,
          driftFrac: 0,
          aboveIndex: k,
          exitProgress: clamp01(eSink / 95),
        });
      }
    }

    visibleLines.push({
      index: k,
      role: "active",
      sinkT: 0,
      opacity: 1,
      scale: 1,
      driftFrac: 0,
      aboveIndex: -1,
      exitProgress: 0,
    });
  } else {
    // Early exit window shortly before k + 1 begins.
    const f = posMs - exitAt;
    if (hasEcho) {
      const fadeDur = red ? FADE_MS : ECHO_FADE_MS;
      const fadeStart = red ? exitAt : Math.max(lines[k].start_ms, exitAt - ECHO_LEAD_MS);
      const u = clamp01((posMs - fadeStart) / fadeDur);
      const opPrev = 0.25 * (1 - u);
      if (opPrev > 0.002) {
        visibleLines.push({
          index: k - 1,
          role: "echo-exit",
          sinkT: 1,
          opacity: opPrev,
          scale: red ? 0.8 : 0.8 * (1 - 0.08 * u),
          driftFrac: red ? 0 : u,
          aboveIndex: k,
          exitProgress: 1,
        });
      }
    }

    if (red) {
      const u = clamp01(f / FADE_MS);
      const op = 1 - u;
      if (op > 0.002) {
        visibleLines.push({
          index: k,
          role: "active",
          sinkT: 0,
          opacity: op,
          scale: 1,
          driftFrac: 0,
          aboveIndex: -1,
          exitProgress: 0,
        });
      } else {
        // After the 120 ms fade-out ends (at nextStart - 30 ms), fade the echo in cleanly.
        const echoStart = exitAt + FADE_MS;
        const echoOp = 0.25 * clamp01((posMs - echoStart) / FADE_MS);
        if (echoOp > 0.002) {
          visibleLines.push({
            index: k,
            role: "echo",
            sinkT: 1,
            opacity: echoOp,
            scale: 0.8,
            driftFrac: 0,
            aboveIndex: k + 1,
            exitProgress: 1,
          });
        }
      }
    } else {
      const sp = spring(f, SINK_STIFFNESS, SINK_DAMPING);
      const tNorm = clamp01(sp);
      visibleLines.push({
        index: k,
        role: "echo",
        sinkT: sp,
        opacity: 1 - 0.75 * tNorm,
        scale: 1 - 0.2 * sp,
        driftFrac: 0,
        aboveIndex: k + 1,
        exitProgress: clamp01(f / 95),
      });
    }
  }

  return { visibleLines, idle: { visible: false, opacity: 0, targetLineIndex: -1 } };
}

