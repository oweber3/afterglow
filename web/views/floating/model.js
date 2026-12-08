// Floating lyrics: what to show at a moment. Pure, no DOM (tests/test_floating_view.mjs).
import { currentLine, currentWord, splitWords } from "../../shared/timing.js";
import { statusOf, timedLines } from "../../shared/lyricstatus.js";

// A line with words to show (skips instrumental gaps), from index i on.
export function nextTextLine(lines, i) {
  for (let j = Math.max(0, i); j < lines.length; j++) {
    if (splitWords(lines[j].text).length) return j;
  }
  return -1;
}

// {mode, current, next, wordIndex, wordProgress, status, lines, note}
//   mode "lines":  lyrics to read. current/next are line indexes (-1: none).
//                  Before the first line, and in a gap, current is -1 and
//                  next is the coming line (the page shows it in the main
//                  place, not yet lit, with the one after it below). `lines`
//                  is what the page draws: the song's timed lines, or its
//                  plain lyrics laid out on an even share of it (untimed
//                  lyrics are read as text, as in every look).
//   mode "title":  no lyrics to read: the song's title, and `note` says why
//                  ("Loading lyrics…", "Instrumental", "Lyrics unavailable").
//   mode "empty":  nothing playing ("Nothing playing", or "Waiting for
//                  Afterglow…" while the backend is not there).
export function frameAt(track, lyrics, posMs) {
  if (!track) return { mode: "empty", current: -1, next: -1, wordIndex: -1, wordProgress: 0 };
  const synced = lyrics && lyrics.status === "synced" && lyrics.track_id === track.id ? lyrics.lines : null;
  const lines = timedLines(track, lyrics, synced);
  if (!lines) {
    const status = lyrics && lyrics.track_id === track.id ? lyrics.status : "loading";
    return {
      mode: "title", current: -1, next: -1, wordIndex: -1, wordProgress: 0, status, lines: null,
      note: statusOf({ track, lyrics, syncedLines: synced }).text,
    };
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
  return { mode: "lines", current, next, wordIndex, wordProgress, lines };
}

// The key of the frame the page is showing: a new key means the page is written again. The
// connection is part of it: with no song at all, "Waiting for Afterglow…" and "Nothing playing" are
// the same empty frame with two different words, so a reconnect has to redraw it (AG32).
export function renderKey(frame, track, connected) {
  return [frame.mode, track ? track.id : "", frame.current, frame.next, frame.status || "",
    connected ? "on" : "off"].join("|");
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
