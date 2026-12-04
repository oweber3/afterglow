// Lens: the wheel. Each word of a line sits on its own face of a 3D wheel; the wheel rolls up to
// the next word as it is sung, as if seen through a fish-eye lens. Pure, no DOM (tests/test_lens.mjs).
import { lineIndexAt } from "../../shared/timing.js";

const FACE_ANGLE = Math.PI / 4;

export const LINE_ROLL_MS = 340;     // the roll from one line's last word to the next line's first
export const SHORT_GAP_MS = 3500;    // a gap shorter than this keeps the line on the wheel
export const END_HOLD_MS = 2000;     // the last line stays this long after it ends

export function wordAngle(index) {
  return 0 - index * FACE_ANGLE;
}

export function wheelMetrics(width, height, textScale) {
  const vmin = Math.min(width, height);
  const heightLimit = Math.min(0.33 * height, 0.255 * vmin * textScale);
  return {
    heightLimit,
    radius: 1.13 * heightLimit + 0.011 * vmin,
    perspective: 1.4 * vmin,
  };
}

// How a word is drawn at `slot` faces from the front (negative: above, already sung).
export function projectWord(slot) {
  const distance = Math.abs(slot);
  const facing = Math.cos(wordAngle(Math.min(distance, 1.5)));
  const restingScale = slot < 0 ? 0.46 : 0.58;
  const prominence = Math.max(0, 1 - distance) ** 2;
  // The word to come stays readable below; the sung word keeps its lit colour visible above.
  const visibility = slot > 0 ? 1.6 : 1.2;
  // Hide the last part of each face before its slot is recycled.
  const edge = 1 - ease((distance - 1.05) / 0.45);

  return {
    scale: restingScale + (1 - restingScale) * prominence,
    opacity: Math.min(1, facing ** 2 * visibility) * edge,
  };
}

// The words on the wheel: the one in front and its neighbours. A line starts alone; its next
// word is revealed partway through the first.
export function wordWindow(center, current, count, showFirstPreview = false) {
  const slot = Math.round(center);
  const last = current === 0 && !showFirstPreview ? 0 : Math.min(count - 1, slot + 1);
  return [Math.max(0, Math.min(count - 1, slot - 1)), Math.max(0, last)];
}

export function ease(progress) {
  const t = Math.max(0, Math.min(1, progress));
  return t ** 2 * (3 - 2 * t);
}

// Hold through most of a word and complete the roll at the next timestamp.
// The first word gets a solo hold before its upcoming word fades in.
export function wordPose(words, current, position) {
  const next = words[current + 1];
  if (!next) return { center: current, preview: current === 0 ? 0 : 1 };

  const start = words[current].start_ms;
  const duration = next.start_ms - start;
  if (duration <= 0) return { center: current, preview: current === 0 ? 0 : 1 };

  const rollMs = Math.min(180, 0.35 * duration);
  const roll = ease((position - next.start_ms + rollMs) / rollMs);
  const preview = current === 0 ? ease(((position - start) / duration - 0.48) / 0.18) : 1;
  return { center: current + roll, preview };
}

// The line on the wheel at `position`, or -1 for none (before the first line, or a long gap).
// A line stays through a short gap to the next one, so the wheel never flashes a title card
// between two lines; the last line stays a moment after it ends.
// lines: [{start_ms, end_ms, timings: [...]}] in order.
export function focusedLine(lines, position) {
  const index = lineIndexAt(lines, position);
  const line = lines?.[index];
  if (!line?.timings?.length) return -1;
  if (!(position >= line.end_ms)) return index;
  const next = lines[index + 1];
  const hold = next ? (next.start_ms - line.end_ms < SHORT_GAP_MS ? Infinity : 0) : END_HOLD_MS;
  return position < line.end_ms + hold ? index : -1;
}

// The scale that fits a word's box (width x height, unscaled) inside the limits: a long word
// shrinks to fit the screen instead of being cut off. Never grows a word.
export function fitScale(width, height, heightLimit, widthLimit) {
  if (!(width > 0) || !(height > 0)) return 1;
  return Math.min(1, heightLimit / height, widthLimit / width);
}

// Moving from one line to the next: the old line rolls on up and away (its sung words keep
// their colour) while the new line's first word rolls in from below. progress 0..1.
// Returns how far each line's wheel is turned past its own resting word, in faces.
export function lineRoll(progress) {
  const t = ease(progress);
  return { outgoing: t, incoming: t - 1, outgoingOpacity: 1 - t };
}
