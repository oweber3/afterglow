// The Aura view's song card: a glass pill at the top with the cover turning slowly like a record,
// the title and artist, and a thin line showing how far into the song it is.

import { hasLyricText } from "../../shared/timing.js";

// The line under the song when there are no timed lyrics to show ("" when there are, or nothing
// plays), worded as the other views word it.
export function posterNote(track, lyrics, syncedLines) {
  if (!track) return "";
  if (!lyrics || lyrics.track_id !== track.id || lyrics.status === "loading") return "Loading lyrics";
  if (lyrics.status === "instrumental") return "Instrumental";
  if (lyrics.status === "plain") return "Lyrics aren't synced for this song";
  if (lyrics.status === "synced" && hasLyricText(syncedLines)) return "";
  return "Lyrics unavailable";
}

// 0..1 through the song, or 0 when the duration is unknown.
export function songFraction(positionMs, durationMs) {
  if (!(durationMs > 0) || !Number.isFinite(positionMs)) return 0;
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

// One turn of the record takes this long (aura.css `spin`: 24s linear, once round).
export const RECORD_TURN_MS = 24000;

// The record's angle in degrees at `ms` of turning, 0..360. The CSS animation (aura.css) turns it
// at the screen's rate; a view drawing at a shorter frame cap turns it itself with this, so the
// record keeps its speed and only the number of steps changes.
export function recordAngle(ms) {
  const t = Number.isFinite(ms) ? ((ms % RECORD_TURN_MS) + RECORD_TURN_MS) % RECORD_TURN_MS : 0;
  return (t / RECORD_TURN_MS) * 360;
}

export function createCard(doc) {
  const el = doc.getElementById("card");
  const art = doc.getElementById("card-art");
  const title = doc.getElementById("card-title");
  const artist = doc.getElementById("card-artist");
  const fill = doc.getElementById("card-progress-fill");
  let on = false, key = "", artUrl = null, frac = -1;
  return {
    update(track, show, fraction) {
      if (track) {
        const k = (track.title || "") + "\n" + (track.artist || "");
        if (k !== key) { key = k; title.textContent = track.title || ""; artist.textContent = track.artist || ""; }
        const u = track.art_url || null;
        if (u !== artUrl) {
          artUrl = u;
          if (u) art.src = u; else art.removeAttribute("src");
        }
      }
      const want = !!show && !!track;
      if (want !== on) { on = want; el.classList.toggle("on", on); }
      const f = Math.round(fraction * 1000) / 1000;
      if (f !== frac) { frac = f; fill.style.transform = `scaleX(${f})`; }
    },
  };
}

// The card used to blur what is behind it (backdrop-filter), which on a Retina screen costs a large
// share of the GPU on every frame, because the colour fields move. Behind the card there is only the
// colour fields (already soft, a blur leaves them as they are) and the film grain (which the blur
// wiped out). So the grain is cut out under the card instead and the blur dropped: the same look.
// While the card fades in or out, the grain under it shows by the part the card does not cover.
// grainMask gives the grain's CSS mask for the card's box (viewport px) and opacity, or "" for none.
export function grainMask(rect, opacity) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0) || !(opacity > 0.001)) return "";
  const r = (n) => Math.round(n * 100) / 100;
  const a = Math.min(1, opacity);
  const rx = r(Math.min(rect.width, rect.height) / 2);   // --ag-radius-pill: a full pill
  const svg = `<svg xmlns='http://www.w3.org/2000/svg'><rect x='${r(rect.left)}' y='${r(rect.top)}'`
    + ` width='${r(rect.width)}' height='${r(rect.height)}' rx='${rx}' fill-opacity='${a.toFixed(3)}'/></svg>`;
  // layer 1 everywhere, minus (exclude) the card's box at the card's opacity
  return `linear-gradient(#000 0 0), url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// Keeps the grain's cut-out on the card: follows it while it fades and slides (about 0.8 s after
// it turns on or off), and when its size or the window changes. Call tick() every frame; it does
// nothing while the card stands still.
export function trackGrainHole(doc, win) {
  const card = doc.getElementById("card");
  const grain = doc.getElementById("grain");
  let until = 0, dirty = true, last = null;
  const wake = () => { dirty = true; };
  if (win.ResizeObserver) new win.ResizeObserver(wake).observe(card);
  win.addEventListener("resize", wake);
  card.addEventListener("transitionrun", (e) => { if (e.target === card) until = Infinity; });
  const settle = (e) => { if (e.target === card) until = win.performance.now() + 50; };
  card.addEventListener("transitionend", settle);
  card.addEventListener("transitioncancel", settle);
  return {
    tick(now) {
      if (!dirty && now > until) return;
      dirty = false;
      const m = grainMask(card.getBoundingClientRect(), parseFloat(win.getComputedStyle(card).opacity));
      if (m === last) return;
      last = m;
      grain.style.maskImage = m || "none";
    },
  };
}
