const FACE_ANGLE = Math.PI / 4;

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

export function projectWord(slot) {
  const distance = Math.abs(slot);
  const facing = Math.cos(wordAngle(Math.min(distance, 1.5)));
  const restingScale = slot < 0 ? 0.46 : 0.58;
  const prominence = Math.max(0, 1 - distance) ** 2;
  const visibility = slot > 0 ? 1.25 : 1;
  // Hide the last part of each face before its slot is recycled.
  const edge = 1 - ease((distance - 1.05) / 0.45);

  return {
    scale: restingScale + (1 - restingScale) * prominence,
    opacity: Math.min(1, facing ** 2 * visibility) * edge,
  };
}

export function wordWindow(center, current, count, showFirstPreview = false) {
  const slot = Math.round(center);
  const last = current === 0 && !showFirstPreview ? 0 : Math.min(count - 1, slot + 1);
  return [Math.max(0, slot - 1), last];
}

function ease(progress) {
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
