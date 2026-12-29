// Position within a sorted lyric line. Only words sharing a start need
// interpolation. Use their sung span, bounded by the next distinct attack.
// Map and the canvas looks use seconds, Bubbles uses milliseconds.
const start = w => typeof w === "number" ? w : w.start_ms ?? w.start;

function group(items, index, end) {
  const from = start(items[index]);
  let first = index, after = index + 1;
  while (first && start(items[first - 1]) === from) first--;
  while (after < items.length && start(items[after]) === from) after++;
  const next = after < items.length ? start(items[after]) : Infinity;
  let until = from;
  for (let i = first; i < after; i++) {
    until = Math.max(until, items[i].end_ms ?? items[i].end ?? from);
  }
  if (until === from) until = Number.isFinite(next) ? next : end;
  const span = Math.min(until, next, end) - from;
  const step = Number.isFinite(span) && span > 0 ? span / (after - first) : 0;
  return { first, after, from, step };
}

export function timedIndex(items, pos, end = Infinity) {
  if (!items?.length || pos < start(items[0])) return 0;
  let lo = 0, hi = items.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (start(items[mid]) <= pos) lo = mid;
    else hi = mid;
  }
  if (!lo || start(items[lo - 1]) !== start(items[lo])) return lo;
  const g = group(items, lo, end);
  return g.step ? Math.min(lo, g.first + Math.floor((pos - g.from) / g.step + 1e-9)) : g.first;
}

// Use the same clock for a page transition and the word that triggers it.
export function timedStart(items, index, end = Infinity) {
  const g = group(items, index, end);
  return g.from + (index - g.first) * g.step;
}
