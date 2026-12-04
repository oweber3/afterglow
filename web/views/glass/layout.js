// Glass: which lines and words are lit, how the lines roll up the card, and how the card drifts.
// Pure, no DOM (tests/test_glass.mjs).
//
// The card shows a few lines at a time. The line being sung sits near the top; the lines below
// it are waiting (plain, dimmer); the lines above it were sung and keep their lit colour as they
// roll up and fade away. Inside the line being sung, each word lights as it is sung and the word
// being sung sits on a solid tile. No other line ever gets the tile or lit words ahead of time.

import { ROTATION, SPEED, TILT } from "./options.js";

export const ROLL_LEAD_MS = 380;  // the roll to the next line starts this much before it is sung
export const ROLL_MS = 620;       // how long the roll takes
export const LINES_BEFORE = 3;    // sung lines kept on the card above the current one
export const LINES_AFTER = 6;     // waiting lines below it (a tall card shows them all)

// The line the card is centred on: the last line whose roll has begun (it starts ROLL_LEAD_MS
// before the line is sung), or the first line before the song's first lyric. -1 for no lines.
export function anchorLine(lines, positionMs, leadMs = ROLL_LEAD_MS) {
  if (!lines?.length) return -1;
  let lo = 0, hi = lines.length - 1, found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start_ms - leadMs <= positionMs) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

// A line's part on the card, from its index and the anchor: "sung", "now" or "next".
export function lineRole(index, anchor) {
  if (index < anchor) return "sung";
  return index === anchor ? "now" : "next";
}

// Inside the line being sung: `lit` words have started (they stay lit), and `active` is the word
// the tile sits under: the latest lit word until the line ends, then -1. Before the line starts,
// nothing is lit. words: [{start_ms}] in order; lineEndMs: when the line is over.
export function wordProgress(words, positionMs, lineEndMs = Infinity) {
  if (!words?.length) return { lit: 0, active: -1 };
  let lit = 0;
  while (lit < words.length && words[lit].start_ms <= positionMs) lit++;
  const active = lit > 0 && positionMs < lineEndMs ? lit - 1 : -1;
  return { lit, active };
}

// How many words of a line are lit and which one has the tile. A waiting line is never lit. The
// line being sung, and a sung line, follow the clock: their words light as they are sung, so the
// line just rolled up keeps its tile on its last word until that word is over (the roll starts a
// moment before the next line), then stays lit through. Lines without word timing (plain
// lyrics) light as a whole when their turn comes.
// line: {start_ms, end_ms, words: [{start_ms}]}; wordCount: the words shown for it.
export function wordsLit(line, role, positionMs, wordCount = line?.words?.length ?? 0) {
  if (role === "next" || !line) return { lit: 0, active: -1 };
  if (line.words?.length) return wordProgress(line.words, positionMs, line.end_ms);
  return { lit: role === "sung" || positionMs >= line.start_ms ? wordCount : 0, active: -1 };
}

// The indexes of the lines on the card around the anchor: [first, last].
export function lineWindow(anchor, count) {
  if (anchor < 0 || count <= 0) return [0, -1];
  return [Math.max(0, anchor - LINES_BEFORE), Math.min(count - 1, anchor + LINES_AFTER)];
}

// How strongly a line shows, by its distance from the anchor (negative: sung lines above).
// Sung lines stay brighter than waiting ones at the same distance: they keep their lit look
// while they roll away, and only fade as they near the top edge.
const SUNG_FADE = [1, 0.74, 0.46, 0.2];
const NEXT_FADE = [1, 0.72, 0.52, 0.36, 0.24, 0.15, 0.07];
export function lineOpacity(offset) {
  const table = offset < 0 ? SUNG_FADE : NEXT_FADE;
  return table[Math.abs(offset)] ?? 0;
}

// The current line is shown at full size, the others a little smaller.
export function lineScale(offset) {
  return offset === 0 ? 1 : 0.88;
}

// Where the card's line track goes so the anchor line sits at the reading point:
// lineTop and lineHeight are the anchor line's layout box inside the track, viewHeight the
// lyric area's height. The reading point is a third of the way down (room for sung lines above).
export const READING_POINT = 0.36;
export function trackOffset(lineTop, lineHeight, viewHeight) {
  return Math.round(viewHeight * READING_POINT - (lineTop + lineHeight / 2));
}

// Plain (unsynced) lyrics: each line gets an even share of the song, at most `maxMs`.
export function plainTimeline(texts, durationMs, maxMs = 6000) {
  const count = texts.length;
  if (!count) return { interval: maxMs, lines: [] };
  const interval = Math.min(maxMs, (Number(durationMs) > 0 ? durationMs : Infinity) / count);
  return {
    interval,
    lines: texts.map((text, index) => ({ text, start_ms: index * interval, end_ms: (index + 1) * interval })),
  };
}

// ---- the card's drift ---------------------------------------------------------------------

// The motion for a set of options: sway (degrees each way around the vertical axis, and the
// time for one sway there and back), the lean back (tilt), a smaller nod around the horizontal
// axis and a slight turn in the card's own plane, each on its own period so the drift never
// visibly repeats. Reduced motion (or a still picture) keeps the pose and drops the movement.
export function driftPlan(options, { reduced = false } = {}) {
  const sway = ROTATION[options?.rotation] ?? ROTATION.gentle;
  const swayMs = SPEED[options?.speed] ?? SPEED.slow;
  const tilt = TILT[options?.tilt] ?? TILT.slight;
  return {
    moving: !reduced && sway > 0,
    sway,
    swayMs,
    tilt,
    nod: +(sway * 0.4).toFixed(3),
    nodMs: Math.round(swayMs * 0.73),
    turn: +(sway * 0.12).toFixed(3),
  };
}

const deg = (n) => `${+n.toFixed(3)}deg`;

// Keyframes for the two nested layers (Web Animations; both alternate, eased in and out like a
// pendulum). Outer: the sway (around the vertical axis). Inner: the lean, the nod and the turn.
export function driftKeyframes(plan) {
  return {
    sway: [{ transform: `rotateY(${deg(-plan.sway)})` }, { transform: `rotateY(${deg(plan.sway)})` }],
    lean: [
      { transform: `rotateX(${deg(plan.tilt - plan.nod)}) rotateZ(${deg(-plan.turn)})` },
      { transform: `rotateX(${deg(plan.tilt + plan.nod)}) rotateZ(${deg(plan.turn)})` },
    ],
  };
}

// The resting pose, used when the card does not move (reduced motion, ?still=1, nothing playing
// yet): turned a little, so the card still reads as an object in space.
export function restingPose(plan) {
  return {
    sway: `rotateY(${deg(plan.sway * 0.45)})`,
    lean: `rotateX(${deg(plan.tilt)}) rotateZ(${deg(-plan.turn * 0.5)})`,
  };
}

// Readability check: the size of the card's farthest corner relative to its centre at the most
// extreme point of the drift (1 = no shrink). perspective, width and height in the same unit.
export function farCornerScale(plan, width, height, perspective) {
  const yaw = (plan.sway * Math.PI) / 180;
  const pitch = ((plan.tilt + plan.nod) * Math.PI) / 180;
  const depth = (width / 2) * Math.sin(yaw) + (height / 2) * Math.sin(pitch);
  return perspective / (perspective + depth);
}

// The perspective distance for a card of this size: far enough that the type keeps its shape
// (from its longer side, so a tall portrait card leaning back stays readable at the top).
export function perspectiveFor(cardWidth, cardHeight = cardWidth) {
  return Math.round(Math.max(cardWidth, cardHeight) * 2.4);
}
