// The Aura view's lyric stack: which lines are on screen and where. The current line sits in the
// middle, large; the line before it above and the next one below, small and faded; one more on
// each side waits off-screen so lines glide in and out. Pure, no DOM: tested in tests/test_aura.mjs.

import { lineIndexAt } from "../../shared/timing.js";

// A sung line stays the current one this long after its end when nothing follows at once
// (no gap line in the lyrics): long enough to read it, short enough not to look stuck.
export const LINGER_MS = 4000;

const hasText = (l) => !!l && typeof l.text === "string" && l.text.trim() !== "";

// The lines around position `pos`:
//   current  index of the line being sung (or just sung), -1 when none (intro, gap, the end)
//   prev     the last line with words before it (or before the gap), -1 when none
//   next     the first line with words after it, -1 when none
//   rest     true in an instrumental stretch: the view shows a softly breathing pause mark
export function stackAt(lines, pos) {
  if (!Array.isArray(lines) || !lines.length) return { current: -1, prev: -1, next: -1, rest: false };
  const i = lineIndexAt(lines, pos);
  const nextFrom = (k) => { for (let j = k; j < lines.length; j++) if (hasText(lines[j])) return j; return -1; };
  const prevFrom = (k) => { for (let j = k; j >= 0; j--) if (hasText(lines[j])) return j; return -1; };
  if (i >= 0 && hasText(lines[i])) {
    const nx = nextFrom(i + 1);
    const end = Number.isFinite(lines[i].end_ms) ? lines[i].end_ms : Infinity;
    if (pos < end + LINGER_MS || (nx >= 0 && lines[nx].start_ms <= pos)) {
      return { current: i, prev: prevFrom(i - 1), next: nx, rest: false };
    }
    return { current: -1, prev: i, next: nx, rest: nx >= 0 };
  }
  // before the first line, or in a gap line
  return { current: -1, prev: prevFrom(i), next: nextFrom(i + 1), rest: true };
}

// The slot of every line to draw: 0 = current, -1 = just above (previous), 1 = just below (next),
// -2 / 2 = off-screen, on their way out or in. Map of line index -> slot.
// With no current line the previous and next lines keep their places around an empty middle.
export function slotsFor(lines, st) {
  const out = new Map();
  const put = (idx, slot) => { if (idx >= 0 && !out.has(idx)) out.set(idx, slot); };
  const prevOf = (k) => { for (let j = k - 1; j >= 0; j--) if (hasText(lines[j])) return j; return -1; };
  const nextOf = (k) => { for (let j = k + 1; j < lines.length; j++) if (hasText(lines[j])) return j; return -1; };
  put(st.current, 0);
  put(st.prev, -1);
  put(st.next, 1);
  if (st.prev >= 0) put(prevOf(st.prev), -2);
  if (st.next >= 0) put(nextOf(st.next), 2);
  return out;
}

// What each slot looks like: scale (of the current line's size) and opacity.
export const SLOT_LOOK = {
  "-2": { s: 0.42, o: 0 },
  "-1": { s: 0.5, o: 0.36 },
  "0": { s: 1, o: 1 },
  "1": { s: 0.5, o: 0.5 },
  "2": { s: 0.42, o: 0 },
};

// Vertical centres (px, from the stack's middle) of the slots, given the natural heights (at full
// size) of the lines in them. The current line is centred; the others stack outward with `gap`
// between them. A missing line leaves room for a one-row line (`row`): the middle stays put.
export function slotOffsets(heights, gap, row) {
  const h = (slot) => (heights[slot] || row) * SLOT_LOOK[slot].s;
  const y = { 0: 0 };
  const h0 = heights[0] || row;
  y[-1] = -(h0 / 2 + gap + h(-1) / 2);
  y[1] = h0 / 2 + gap + h(1) / 2;
  y[-2] = y[-1] - h(-1) / 2 - gap - h(-2) / 2;
  y[2] = y[1] + h(1) / 2 + gap + h(2) / 2;
  return y;
}

// The offsets of the slots and the factor the whole stack has to be drawn at (0..1), so that
// nothing in it leaves the screen: a line longer than the window wraps into more rows than there is
// room for, and the current line is the one that must stay inside. `up` and `down` are the px from
// the middle of the stack to the top and the bottom of the window; a line missing from `heights`
// takes a one-row line's room, as slotOffsets has it. Scaling the offsets and the lines' sizes by
// the same factor keeps the gaps between them. With room to spare the factor is 1 and the stack is
// exactly as slotOffsets lays it out.
// Only the slots the view can see count: the two waiting outside (opacity 0) are already off the
// screen, so a long line there must not shrink the line being read. When one of them comes in, the
// view eases the factor with the rest of the stack (aura.js approach), so nothing jumps.
export function stackPlacement(heights, gap, row, up, down) {
  const y = slotOffsets(heights, gap, row);
  let above = 0;
  let below = 0;
  for (const key of Object.keys(heights)) {
    const slot = Number(key);
    if (!(SLOT_LOOK[slot].o > 0)) continue;   // off the screen: it never makes the stack shrink
    const h = (heights[key] || row) * SLOT_LOOK[slot].s;
    above = Math.max(above, h / 2 - y[slot]);
    below = Math.max(below, h / 2 + y[slot]);
  }
  const fit = Math.min(up / Math.max(above, 1e-6), down / Math.max(below, 1e-6));
  return { y, fit: fit > 0 ? Math.min(1, fit) : 0 };
}

// Exponential approach of `cur` toward `target` over dt ms with time constant tau ms.
export function approach(cur, target, dt, tau) {
  if (!(tau > 0)) return target;
  return cur + (target - cur) * (1 - Math.exp(-Math.max(0, dt) / tau));
}

// The state of each word of the current line: "sung", "now" or "soon".
export function wordStates(words, pos) {
  return words.map((w) => (pos >= w.end_ms ? "sung" : pos >= w.start_ms ? "now" : "soon"));
}

// A word's opacity and its glow's (aura.css), as targets: on the current line a word still to come
// is dim and the word being sung glows; every other word is full and none glows.
export const WORD_DIM = 0.34;
export function wordLook(state, cur) {
  if (!cur) return { w: 1, g: 0 };
  return { w: state === "sung" || state === "now" ? 1 : WORD_DIM, g: state === "now" ? 1 : 0 };
}

// The fades aura.css gives those two opacities (ms), and its short ones for a still or reduced motion.
export const WORD_FADE_MS = 450;
export const GLOW_FADE_MS = 600;
export const QUICK_FADE_MS = 120;

// One step of a fade from `cur` toward `target` lasting `ms` from end to end (0 to 1): what the
// view draws itself at Balanced, where a CSS transition would run at the screen's full rate.
export function fadeToward(cur, target, dt, ms) {
  if (!(ms > 0)) return target;
  const step = Math.max(0, dt) / ms;
  return cur < target ? Math.min(target, cur + step) : Math.max(target, cur - step);
}
