// Pure motion maths for the bubbles view (no DOM): springs for the thread, the entrance,
// exit and dots morph of a bubble, the "delivered" settle, word arrival and ripple rings.
// Everything is a function of lyric time, so paused frames freeze mid-animation.
import { timedIndex } from "../../shared/lineprogress.js";
import { spring, clamp01 } from "./spring.js";

// One lively spring family (visible overshoot, quick settle), shared by every movement.
export const SLIDE = [340, 17];   // the thread sliding up        (~19% overshoot)
export const POP = [380, 22];     // a bubble growing from its tail (~11%: a whole bubble is big)
export const RISE = [320, 19];    // a new bubble rising into place
export const WORD = [300, 13];    // a word dropping into place   (~28%, one rebound)
export const LEAD_MS = 100;       // older bubbles start sliding this long before a new line
export const SETTLE_MS = 1100;    // a slide is finished after this long
export const EXIT_MS = 340;       // oldest bubble fading and shrinking away
export const FADE_MS = 120;       // reduced motion: plain fades
export const RING_MS = 500;       // life of one ripple ring
export const ECHO_MS = 90;        // second, fainter ring after a strong word

const ease = (k) => k * k * (3 - 2 * k);

export const slide = (e) => spring(e, SLIDE[0], SLIDE[1]);

// How far ahead of a change the thread starts moving, given the time since the previous change.
export function leadFor(dtPrev) {
  return Math.min(LEAD_MS, Math.max(0, 0.25 * dtPrev));
}

// [T0, T1, ...] sorted change times -> [{T, s}] with s = T - lead.
export function stepsOf(times) {
  return times.map((T, k) => ({ T, s: T - leadFor(k ? T - times[k - 1] : Infinity) }));
}

// Which bubbles of the thread are on screen, newest first. keys and heights run in the same order;
// y is px up from the thread's bottom anchor, fit the shrink a bubble needs to sit in the thread at
// all. The newest bubble is never dropped: a line longer than the whole thread shrinks to fit it
// (never below MIN_FIT), and it is the older bubbles that leave first. Past MIN_FIT the bubble keeps
// that size and shows a window of its content (bubbleWindow). `rank` is the bubble's place in keys.
// `room` is the thread's usable height: what is left of it under the fade at its top (bubbles.css).
// Leave at least two thirds of the thread for the lead, even if a backing
// part spans dozens of wrapped rows. The backing words scroll independently.
export function backingHeight(room, height) {
  return Math.min(height, Math.max(0, Math.floor(room / 3)));
}

export const MIN_FIT = 0.3;
export function threadLayout(keys, heights, room, gap) {
  const out = [];
  if (!(room > 0)) return out;
  let off = 0;
  for (let rank = 0; rank < keys.length; rank++) {
    const h0 = Math.max(0, heights[rank] || 0);
    const fit = rank === 0 && h0 > room ? Math.max(MIN_FIT, room / h0) : 1;
    const h = Math.min(room, h0 * fit);   // at MIN_FIT a huge line takes the thread and no more
    if (off + h > room + 1) break;        // never into the header
    out.push({ key: keys[rank], rank, y: -off, fit });
    off += h + gap;
  }
  return out;
}

// The window a bubble too tall even for MIN_FIT shows. The thread has `room` px on screen for the
// item, so `room / fit` of the item's own px are in view and the rest of the bubble's content is cut
// away; the words slide so the one being sung is one of the rows in the window, with the rows before
// it for context. h and bh are the item's and the bubble's heights, rows the words' tops in the
// bubble, sung the word being sung. Returns the px cut off the bubble's top (clip) and the px its
// words are slid down by (scroll); a bubble that fits is left alone.
export function bubbleWindow({ h, bh, rows, sung, room, fit = 1 }) {
  if (!(room > 0) || !(fit > 0) || !(bh > 0)) return { clip: 0, scroll: 0 };
  const above = Math.max(0, h - bh);          // the stamp and the place card over the bubble
  const band = room / fit - above;            // the bubble's own px that fit under the thread's fade
  const clip = bh - band;
  // Nothing of the bubble fits (a window is all its stamp and card leave): leave it to the thread's
  // own fade rather than clipping the line away entirely.
  if (!(clip > 0) || clip >= bh) return { clip: 0, scroll: 0 };
  const row = rows && rows.length ? rows[Math.min(Math.max(0, sung | 0), rows.length - 1)] : 0;
  return { clip, scroll: Math.min(clip, Math.max(0, clip - Math.max(0, row || 0))) };
}

export const sungIndexOf = timedIndex;

// The thread at `pos`. base: Map key -> {y, op, rank, kind} (layout before the first active
// step). steps: [{T, s, L}] (L: layout once that step is reached), every s <= pos.
// Each change adds its own spring on top of the unfinished ones, so fast lines blend
// instead of snapping. Returns Map key -> {y, op, enterT, gone, exitAt, morph}.
// y is px (negative = up from the anchor). An item that leaves keeps moving with the
// stack; a typing-dots bubble replaced by the line it announced morphs instead.
// fit (the shrink a tall line needs) springs with y, so a line that starts or stops needing it
// grows into its size instead of snapping.
export function blendStack(pos, base, steps, reduced = false) {
  const tr = new Map();
  for (const [k, v] of base) {
    tr.set(k, { y: v.y, ty: v.y, op: v.op, to: v.op, fit: v.fit || 1, fitTo: v.fit || 1, enterT: null, gone: false, exitAt: null, morph: null });
  }
  let prev = base;
  for (const st of steps) {
    const sp = reduced ? 1 : slide(pos - st.s);
    const so = clamp01(sp);
    const L = st.L;
    // how far the stack moves: the oldest item present before and after
    let shift = 0, oldest = Infinity;
    for (const [k, v] of L) {
      const p = prev.get(k);
      if (p && p.y < oldest) { oldest = p.y; shift = v.y - p.y; }
    }
    let newBottom = null, dots = null;
    for (const [k, v] of L) if (v.rank === 0 && !prev.has(k)) newBottom = k;
    for (const [k, p] of prev) if (p.kind === "dots" && p.rank === 0 && !L.has(k) && newBottom) dots = k;
    for (const [k, t] of tr) {
      const v = L.get(k);
      if (v && !t.gone) {
        t.y += (v.y - t.ty) * sp; t.ty = v.y;
        t.op += (v.op - t.to) * so; t.to = v.op;
        t.fit += ((v.fit || 1) - t.fitTo) * sp; t.fitTo = v.fit || 1;
      } else if (!v) {
        if (!t.gone) {
          t.gone = true;
          if (k === dots) { t.exitAt = st.T; t.morph = newBottom; continue; }
          t.exitAt = st.s;
        }
        if (t.morph) continue;
        t.y += shift * sp; t.ty += shift;
      } else { // came back (only after odd seeks): treat as new
        tr.set(k, { y: v.y, ty: v.y, op: v.op, to: v.op, fit: v.fit || 1, fitTo: v.fit || 1, enterT: st.T, gone: false, exitAt: null, morph: null });
      }
    }
    for (const [k, v] of L) {
      if (!tr.has(k)) {
        tr.set(k, { y: v.y, ty: v.y, op: v.op, to: v.op, fit: v.fit || 1, fitTo: v.fit || 1, enterT: st.T,
          gone: false, exitAt: null, morph: k === newBottom ? dots : null });
      }
    }
    prev = L;
  }
  return tr;
}

// A new bubble: rises from half its height below, grows from its tail corner, sharpens.
// rise is a fraction of the bubble height; blur 0..1.
export function enterOf(e, reduced = false) {
  if (!(e >= 0)) return { op: 0, sc: 0.3, rise: 0.5, blur: 1 };
  if (reduced) return { op: clamp01(e / FADE_MS), sc: 1, rise: 0, blur: 0 };
  return {
    op: clamp01(e / 110),
    sc: 0.3 + 0.7 * spring(e, POP[0], POP[1]),
    rise: 0.5 * (1 - spring(e, RISE[0], RISE[1])),
    blur: 1 - clamp01(e / 160),
  };
}

// The oldest bubble leaving: fades, shrinks a little, softens. Never pops.
export function exitOf(e, reduced = false) {
  const k = ease(clamp01(Math.max(0, e) / (reduced ? FADE_MS : EXIT_MS)));
  return { op: 1 - k, sc: reduced ? 1 : 1 - 0.1 * k, blur: reduced ? 0 : k };
}

// Typing dots turning into the line they announced: p goes 0 -> 1 (with overshoot).
export function morphOf(e, reduced = false) {
  if (!(e >= 0)) return { p: 0, op: 0 };
  if (reduced) return { p: 1, op: clamp01(e / FADE_MS) };
  return { p: spring(e, POP[0], POP[1]), op: clamp01(e / 90) };
}

// "Delivered": 0 before the line, rises to 1 while it is sung, then settles back to 0
// with a tiny undershoot once the singing ends.
export function emphasisOf(pos, start, sungEnd) {
  if (pos < start) return 0;
  const up = clamp01((pos - start) / 200);
  if (pos < sungEnd) return up;
  return up * (1 - spring(pos - sungEnd, 260, 20));
}

// A word arriving: raised ~0.35 em and small, slightly blurred, then drops past the
// baseline and bounces back. y and blur in em; sc is the scale.
export function wordArrive(e) {
  if (!(e > 0)) return { y: 0, sc: 1, blur: 0, op: 0 };
  const s = spring(e, WORD[0], WORD[1]);
  return {
    y: -0.35 * (1 - s),
    sc: 0.6 + 0.4 * s,
    blur: 0.07 * (1 - clamp01(e / 180)),
    op: clamp01(e / 90),
  };
}

// Where recent beats and level jumps landed, oldest dropped first. `count` goes up with
// every one, so it still says "a new one was heard" once the list is full.
export function accentLog(max = 64) {
  const times = [];
  return {
    count: 0,
    add(ms) {
      times.push(ms);
      if (times.length > max) times.shift();
      this.count++;
    },
    clear() {
      times.length = 0;
      this.count++;
    },
    near: (ms) => times.some((t) => Math.abs(t - ms) <= 120),
  };
}

// Which words send a ring off the bubble: only the stressed landings of a phrase.
// wt: [{text, start_ms, end_ms}]; real: the line has real per-word times (else estimated).
// accentAt(ms) -> true when an audio beat or level jump lands near that time (boost only).
// Returns [{i, s, boosted}] in time order, at most one per RING_GAP_MS.
export const RING_GAP_MS = 600, PAUSE_MS = 300, HOLD_K = 1.6;
const PUNCT = /[,;:.!?…–—-]["'”’)\]]*$/;
export function emphasisEvents(wt, real, accentAt = () => false) {
  const n = wt.length;
  if (!n) return [];
  const last = n - 1;
  let median = 0;
  if (real && n > 2) {
    const d = wt.slice(0, last).map((w) => w.end_ms - w.start_ms).sort((a, b) => a - b);
    median = d[Math.floor(d.length / 2)];
  }
  const cand = [];
  for (let i = 0; i < n; i++) {
    const w = wt[i];
    let hit = i === last;
    if (!hit && real) {
      const pause = wt[i + 1].start_ms - w.end_ms;
      const held = w.end_ms - w.start_ms;
      hit = pause >= PAUSE_MS || (median > 0 && held >= HOLD_K * median && held >= 250);
    }
    if (!hit && !real && PUNCT.test(w.text || "")) hit = true;   // estimated timing: phrase break in the text
    if (hit) cand.push(i);
  }
  // rate limit, walking back from the line's end: a collision keeps the later word
  const kept = [];
  for (let k = cand.length - 1; k >= 0; k--) {
    const i = cand[k];
    if (kept.length && wt[kept[0].i].start_ms - wt[i].start_ms < RING_GAP_MS) {
      if (kept[0].i === last && i === last - 1) kept[0].s = 1.15;   // two-word ending: one, stronger ring
      continue;
    }
    kept.unshift({ i, s: 1, boosted: false });
  }
  for (const ev of kept) {
    if (accentAt(wt[ev.i].start_ms)) { ev.boosted = true; ev.s = Math.max(ev.s, 1.25); }
  }
  return kept;
}

// The rings alive at pos: the latest event's ring, plus a softer one behind it when the
// hit was boosted. [{e, s, id}]
export function ringsAt(pos, wt, events) {
  let ev = null;
  for (const x of events) if (wt[x.i].start_ms <= pos) ev = x;
  if (!ev) return [];
  const e = pos - wt[ev.i].start_ms;
  const out = [];
  if (e < RING_MS) out.push({ e, s: ev.s, id: ev.i });
  if (ev.boosted && e >= ECHO_MS && e - ECHO_MS < RING_MS) out.push({ e: e - ECHO_MS, s: ev.s * 0.55, id: ev.i + 0.5 });
  return out;
}

// One ring's look: d = how far out it has travelled (vmin, about 1 to 1.6), op its opacity.
export function ringLook(e, s) {
  const k = clamp01(e / RING_MS);
  const out = 1 - (1 - k) ** 3;
  return { d: (0.75 + 0.6 * s) * out, op: Math.min(1, 0.95 * s) * (1 - k) ** 1.5 * clamp01(e / 25) };
}

// Tail geometry uses the same units as the bubble corner. Retraction follows lyric time.
const TAIL = { root: [4.5, -0.18], belly: [2.16, 0.27], tip: [0.58, 1.19], bend: [0.16, 1.3], nib: [0.4, 0.79], back: [1.15, 0.09], shoulder: [1.26, -1.8], pivot: [3.6, -0.36] };
export function tailAmount(pos, nextStart, reduced = false) {
  if (nextStart == null || pos < nextStart) return 1;
  return reduced ? 0 : 1 - clamp01((pos - nextStart - 160) / 160);
}
export function tailPath(amount, inward) {
  const p = (name) => TAIL[name].map((v, i) => {
    const n = TAIL.pivot[i] + (v - TAIL.pivot[i]) * amount;
    return (i === 0 ? inward * n : n).toFixed(2);
  }).join(' ');
  return `M ${p('root')} Q ${p('belly')} ${p('tip')} Q ${p('bend')} ${p('nib')} Q ${p('back')} ${p('shoulder')} Z`;
}
