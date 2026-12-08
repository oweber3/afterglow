// What a look shows when it has no lyric line to draw: one short status message, worded the same
// way everywhere, plus the two cases that are not a message at all - a gap inside a song (three
// dots) and lyrics without timing, which are shown as text on an even share of the song.
//
// The owner's rule for every look: a look never goes blank. No lyrics, loading, idle and waiting
// for the connection each show a short message; an instrumental is not "missing lyrics"; a gap
// between two lines shows dots; untimed (plain) lyrics are read as text rather than replaced by a
// note. Whatever is on screen is also what a screen reader is told: a look either shows this text
// visibly in its own status line or hands the same string to its announce-only element.
//
//   import { statusOf } from "../../shared/lyricstatus.js";
//   const state = statusOf({ connected: ag.connected, track: ag.track, lyrics: ag.lyrics, syncedLines: ag.syncedLines });
//   statusBox.textContent = state.text;   // "" when there are lines to draw
//
//   const lines = timedLines(ag.track, ag.lyrics, ag.syncedLines);   // synced, or plain as text
//
// Pure apart from mountStatus, which builds the status line a look without one of its own can use
// (ribbon, kinetic, neon). Tokens come from web/shared/tokens.css.

import { hasLyricText, plainTimeline, wordTimings } from "./timing.js";

// The one wording. Keep these short: they are read at a glance and announced.
export const STATUS = Object.freeze({
  idle: "Nothing playing",
  waiting: "Waiting for Afterglow…",
  loading: "Loading lyrics…",
  instrumental: "Instrumental",
  unavailable: "Lyrics unavailable",
});

// A gap between two lyric lines (or a long instrumental stretch between songs' lyrics), as Aura's
// breathing dots and Glass show it.
export const GAP = "…";

// The lines of a plain (unsynced) lyric block: one per printed line, blank lines dropped.
export function plainText(plain) {
  return String(plain || "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
}

// The lines a look draws for the song it is showing: the timed lines when the song has them, the
// plain lyrics laid out on an even share of it when they are all it has (untimed lyrics are shown
// as text, never replaced by a note), or null when there is nothing to draw. Lines are
// {text, start_ms, end_ms} without word timing: every look estimates the words inside a line.
export function timedLines(track, lyrics, syncedLines = null) {
  if (!track || !lyrics || lyrics.track_id !== track.id) return null;
  if (lyrics.status === "synced") return hasLyricText(syncedLines) ? syncedLines : null;
  if (lyrics.status === "plain") {
    const lines = plainLines(plainText(lyrics.plain), track.duration_ms);
    return lines.length ? lines : null;
  }
  return null;
}

// The longest a plain (untimed) line may stand. A song with a duration spreads its lines over the
// whole of it, so the last line is still on screen at the end; six seconds is the fallback for a
// song with no duration to spread over. Never a cap of its own: a short song's plain lyrics used to
// run out of time two thirds of the way through, and the looks then had a line to draw no more.
const PLAIN_LINE_MAX_MS = 6000;

// The share of the song one plain line gets, as plainTimeline's cap.
export function plainShare(durationMs) {
  return Number(durationMs) > 0 ? Infinity : PLAIN_LINE_MAX_MS;
}

// With no duration to spread over, the song's last plain line is held this long after its own turn:
// however long the song turns out to be, a look has a line to read (Eclipse used to empty out after
// three lines, eighteen seconds in).
const PLAIN_HOLD_MS = 30 * 60 * 1000;

// A song's untimed (plain) lyrics as the lines every look draws: one printed line at a time, each on
// an even share of the song (plainTimeline). By default (`hold: true`) the last plain line has no
// end time (Infinity) so it stays visible until the track changes, even at the exact end of the
// song with lyric lead or past any fallback hold when duration is unknown. Looks that need a finite
// song duration for word/gauge planning (map, notifications) pass `{ hold: false }`.
export function plainLines(texts, durationMs, { hold = true } = {}) {
  const { lines } = plainTimeline(texts, durationMs, plainShare(durationMs));
  if (!lines.length) return lines;
  const last = lines[lines.length - 1];
  const end = hold
    ? Infinity
    : (Number(durationMs) > 0 ? Math.max(last.end_ms, Number(durationMs)) : last.start_ms + PLAIN_HOLD_MS);
  return [...lines.slice(0, -1), { ...last, end_ms: end }];
}

// The words of one plain line, for a look that walks them word by word (map, notifications): the
// shared estimate inside the line, with its last word held to the end of the line's finite share
// of the song.
export function plainLineWords(line) {
  const words = wordTimings(line, { leadMs: 0 });
  if (!words.length) return words;
  const last = words[words.length - 1];
  const end = Number.isFinite(line.end_ms) ? Math.max(last.end_ms, line.end_ms) : last.end_ms;
  return [...words.slice(0, -1), { ...last, end_ms: end }];
}

// A short identity for a lyrics message, for the caches a look keeps of a song's words: a plain
// lyric that is upgraded to a synced one (same song, new message) must not be drawn with the words
// estimated for the other. Everything that decides a word's timing is in it: the status, whether
// real word timing came with it, where the lyrics came from, and how much text there is.
export function lyricsId(track, lyrics) {
  if (!track) return "";
  const id = String(track.id || "");
  if (!lyrics || lyrics.track_id !== track.id) return `${id}|none`;
  const lines = Array.isArray(lyrics.lines) ? lyrics.lines.length : 0;
  const plain = typeof lyrics.plain === "string" ? lyrics.plain.length : 0;
  return [id, lyrics.status || "", lyrics.word_synced ? "words" : "lines", lyrics.source || "", lines, plain].join("|");
}

const state = (kind) => ({ kind, text: STATUS[kind] || "" });

// What to say when there is no line to show: {kind, text}. kind "" means the look has lines to
// draw (timed or plain), so it shows them and says nothing.
//   connected  false while the app's backend is not reachable (Waiting for Afterglow…)
//   track      the song on screen, or null
//   lyrics     the lyrics message, or null
//   syncedLines the client's timed lines for the track (ag.syncedLines)
export function statusOf({ connected = true, track = null, lyrics = null, syncedLines = null } = {}) {
  if (!track) return state(connected === false ? "waiting" : "idle");
  if (timedLines(track, lyrics, syncedLines)) return state("");
  const mine = !!lyrics && lyrics.track_id === track.id;
  if (!mine || lyrics.status === "loading") return state("loading");
  if (lyrics.status === "instrumental") return state("instrumental");
  return state("unavailable");
}

// The wording for a look that has already worked out its own state, in its own words: "idle",
// "loading", "instrumental" or "not_found" (its own or the app's), and "" when it has lines to read
// ("synced", "plain"). A view that reads the messages itself can say this instead of keeping a table.
export function statusWords(kind, connected = true) {
  if (kind === "synced" || kind === "plain") return "";
  if (kind === "idle") return connected === false ? STATUS.waiting : STATUS.idle;
  if (kind === "loading") return STATUS.loading;
  if (kind === "instrumental") return STATUS.instrumental;
  return STATUS.unavailable;
}

// What a look's status line says at a moment: the state's wording when there is nothing to read,
// the dots of a gap inside a song, or "" when there is a line on screen. `blank` is the look's own
// judgement that no line of the song is visible right now (a gap between two lines).
export function statusAt(state, { reading = false, blank = false } = {}) {
  if (!reading) return state ? state.text : "";
  return blank ? GAP : "";
}

// The line a look announces for a song with no lyric to draw: the song, then the status, as the
// views have always joined them ("Paper Lanterns. The Tidepools. Instrumental"). The same string is
// what a look shows, so nothing is announced that cannot be seen.
export function statusLine({ title = "", artist = "", text = "" } = {}) {
  return [title, artist, text].map((part) => String(part || "").trim()).filter(Boolean).join(". ");
}

// ---- the status line a look can mount (DOM) ------------------------------------------------

const CSS = `
.ag-status {
  position: fixed; left: 50%; top: var(--ag-status-top, 50%); transform: translate(-50%, -50%);
  margin: 0; max-width: min(84vw, 26em); z-index: 2;
  font-family: var(--ag-font-system); font-size: clamp(13px, 1.5vmin, 19px); line-height: 1.3;
  letter-spacing: 0.01em; text-align: center; text-wrap: balance;
  color: var(--ag-white-60); opacity: 0; transition: opacity 160ms ease; pointer-events: none;
}
.ag-status.on { opacity: 1; }
@media (prefers-reduced-motion: reduce) { .ag-status { transition: none; } }
html.still .ag-status, html.reduced .ag-status { transition: none; }
/* A look that paints its own words on a canvas (constellation) mounts this line for the screen
   reader alone: the same text is on screen already, so the page shows it once, and it is still
   announced. */
.ag-status.sr {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
`;

function addStyle(doc) {
  if (!doc || doc.getElementById("ag-status-css")) return;
  const st = doc.createElement("style");
  st.id = "ag-status-css";
  st.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(st);
}

// A look's status line: one element, visible exactly while there is something to say, and a live
// region of its own, so the words on screen are the words announced. set("") hides it.
// Where it sits: its own --ag-status-top (a look's stylesheet may set it).
// `visuallyHidden` gives the same element with no pixels of its own, for a look that paints the
// words on a canvas (constellation): the words are on screen once, and still announced.
export function mountStatus(doc = document, { className = "", visuallyHidden = false } = {}) {
  addStyle(doc);
  const el = doc.createElement("p");
  el.className = ["ag-status", visuallyHidden ? "sr" : "", className].filter(Boolean).join(" ");
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  let shown = "";
  (doc.body || doc.documentElement).append(el);
  return {
    element: el,
    set(text) {
      const next = String(text || "");
      if (next === shown) return;
      shown = next;
      el.textContent = next;
      el.classList.toggle("on", !!next);
    },
    get text() { return shown; },
  };
}
