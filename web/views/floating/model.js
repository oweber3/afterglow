// Floating lyrics: what to show at a moment. Pure, no DOM (tests/test_floating_view.mjs).
import { currentLine, currentWord, hasLyricText, splitWords } from "../../shared/timing.js";

// A line with words to show (skips instrumental gaps), from index i on.
export function nextTextLine(lines, i) {
  for (let j = Math.max(0, i); j < lines.length; j++) {
    if (splitWords(lines[j].text).length) return j;
  }
  return -1;
}

// {mode, current, next, wordIndex, wordProgress, status}
//   mode "lines":  synced lyrics. current/next are line indexes (-1: none).
//                  Before the first line, and in a gap, current is -1 and
//                  next is the coming line (the page shows it in the main
//                  place, not yet lit, with the one after it below).
//   mode "title":  no synced lyrics (or none with text): the song's title.
//   mode "empty":  nothing playing.
export function frameAt(track, lyrics, posMs) {
  if (!track) return { mode: "empty", current: -1, next: -1, wordIndex: -1, wordProgress: 0 };
  const lines = lyrics && lyrics.status === "synced" && lyrics.track_id === track.id ? lyrics.lines : null;
  if (!lines || !hasLyricText(lines)) {
    return { mode: "title", current: -1, next: -1, wordIndex: -1, wordProgress: 0, status: lyrics && lyrics.track_id === track.id ? lyrics.status : "loading" };
  }
  const l = currentLine(lines, posMs);
  let current = l.index;
  // A gap line, or a line already finished singing with a long gap after it: no current line.
  if (current >= 0 && (l.gap || posMs >= lines[current].end_ms)) current = -1;
  const next = nextTextLine(lines, (current >= 0 ? current : Math.max(l.index, -1)) + 1);
  let wordIndex = -1;
  let wordProgress = 0;
  if (current >= 0) {
    const w = currentWord(lines[current], posMs);
    wordIndex = w.index;
    wordProgress = w.progress;
    // After the last word is sung the whole line stays lit.
    if (w.words.length && wordIndex === w.words.length - 1 && posMs >= w.words[wordIndex].end_ms) wordProgress = 1;
  }
  return { mode: "lines", current, next, wordIndex, wordProgress };
}

// The page's settings from the desktop app, or from the URL when the page is
// opened on its own (?size=28&opacity=0.6&clickthrough=1), for previews.
export function stateFromSearch(search) {
  const q = new URLSearchParams(search || "");
  const num = (k, lo, hi, d) => {
    const v = Number(q.get(k));
    return q.get(k) !== null && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  };
  return {
    fontSize: num("size", 14, 72, 28),
    opacity: num("opacity", 0, 1, 0.6),
    clickThrough: q.get("clickthrough") === "1",
    keys: { toggle: "Ctrl+Alt+L", clickThrough: "Ctrl+Alt+T" },
  };
}

// The same state, made valid (it comes over IPC).
export function cleanState(s, fallback) {
  const o = s && typeof s === "object" ? s : {};
  const f = fallback || stateFromSearch("");
  const fin = (v) => typeof v === "number" && Number.isFinite(v);
  return {
    fontSize: fin(o.fontSize) ? Math.min(72, Math.max(14, o.fontSize)) : f.fontSize,
    opacity: fin(o.opacity) ? Math.min(1, Math.max(0, o.opacity)) : f.opacity,
    clickThrough: typeof o.clickThrough === "boolean" ? o.clickThrough : f.clickThrough,
    keys: o.keys && typeof o.keys === "object" ? { toggle: o.keys.toggle || null, clickThrough: o.keys.clickThrough || null } : f.keys,
  };
}
