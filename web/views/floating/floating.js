// Floating lyrics page: the current line (word-highlighted in the album accent) and the
// next line, on a soft backing in a see-through window (electron/floating/). Opened on its
// own in a browser it works too, with ?size=28&opacity=0.6&clickthrough=1 for previews.
// Not a per-monitor view: no quick panel, no view options (tests/test_quickpanel.mjs skips it).
// A window with no line to draw - a gap between two lines, the wait for the first, the outro
// after the last - shows the shared dots (…) until the song moves on, never a blank window.
//
// Low cost: renders at most 60 times a second (shared/framecap.js), only while the song
// plays and the window is visible, and touches the page only when something changed.
import { createClient } from "../../shared/demo.js";
import { wordTimings } from "../../shared/timing.js";
import { accentFor, lyricsFont } from "../../shared/prefs.js";
import { lyricsFamily } from "../../shared/fonts.js";
import { frameGate, followQuality } from "../../shared/framecap.js";
import { startVisibleLoop } from "../../shared/visibility.js";
import { frameAt, renderKey, stateFromSearch, cleanState } from "./model.js";
import { GAP, mountStatus, statusLine, statusOf } from "../../shared/lyricstatus.js";

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const body = document.body;
const bridge = window.afterglowFloating || null; // the desktop app's preload
const ag = createClient(); // ?demo=1: the built-in demo song, no backend needed
followQuality(ag);   // Settings > Quality: Balanced draws at 30 fps (shared/framecap.js)
// #text has aria-live="off" so word-by-word spans never chatter; what the window shows - a line,
// the dots of a gap, a status message - is announced once, as it changes, through the shared polite
// status element outside #text.
const status = mountStatus(document, { visuallyHidden: true });

// -- settings from the app ---------------------------------------------------------

let state = stateFromSearch(location.search);
let toastTimer = 0;

function toast(text, ms = 3200) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

function applyState(next) {
  const was = state;
  state = cleanState(next, state);
  root.style.setProperty("--size", `${state.fontSize}px`);
  root.style.setProperty("--backing", String(state.opacity));
  body.classList.toggle("through", state.clickThrough);
  // A drag or resize the app ended (click-through came on mid-drag): no grabbing look left.
  if (state.clickThrough) $("panel").classList.remove("dragging", "resizing");
  if (state.clickThrough && !was.clickThrough) {
    const key = state.keys.clickThrough;
    toast(key ? `Click-through on. ${key} or the tray icon turns it off` : "Click-through on. The tray icon turns it off");
  } else if (!state.clickThrough && was.clickThrough) {
    toast("Click-through off", 1600);
  }
  if (state.fontSize !== was.fontSize) refit();
}
applyState(state);
if (state.clickThrough) toast(`Click-through on. ${state.keys.clickThrough || "The tray icon"} turns it off`);
if (bridge) bridge.onState(applyState);

const act = (name) => bridge && bridge.action(name);
$("smaller").addEventListener("click", () => act("fontSmaller"));
$("bigger").addEventListener("click", () => act("fontBigger"));
$("through").addEventListener("click", () => act("clickThrough"));
$("close").addEventListener("click", () => act("close"));
$("through").title = `Click-through: clicks go to the window underneath${state.keys.clickThrough ? ` (${state.keys.clickThrough} turns it off)` : ""}`;

// -- hover, drag and resize --------------------------------------------------------

document.addEventListener("mouseenter", () => body.classList.add("hover"));
document.addEventListener("mouseleave", () => body.classList.remove("hover"));
document.addEventListener("mousemove", () => body.classList.add("hover"), { passive: true });

// While a button is held the app moves (or resizes) the window to follow the cursor.
function follow(el, kind, cls) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || state.clickThrough) return;
    if (kind === "drag" && e.target.closest("#bar, #grip")) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    $("panel").classList.add(cls);
    act(`${kind}Start`);
    const end = () => {
      el.removeEventListener("pointerup", end);
      el.removeEventListener("lostpointercapture", end);
      $("panel").classList.remove(cls);
      act(`${kind}End`);
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("lostpointercapture", end);
  });
}
follow($("panel"), "drag", "dragging");
follow($("grip"), "resize", "resizing");

// -- lyrics --------------------------------------------------------------------------

const cur = $("cur");
const next = $("next");
let shownKey = "";
let words = [];      // spans of the current line
let litIndex = -2;   // word index the spans show
let lastP = -1;
let accent = "";
let family = "";

function textOf(lines, i) {
  return i >= 0 && lines[i] ? lines[i].text.trim() : "";
}

// The main line as one piece of plain text - a status message, the song's title, the dots of a
// gap. The words of the line before go first (replaceChildren, as Glass and Liquid clear a line):
// a span left behind would still be on the page under the new words.
function plainLine(text) {
  cur.replaceChildren();
  if (text) cur.append(text);
}

function buildLine(line) {
  cur.replaceChildren();
  words = [];
  litIndex = -2;
  lastP = -1;
  for (const [i, w] of wordTimings(line).entries()) {
    if (i) cur.append(" ");
    const s = document.createElement("span");
    s.className = w.adlib ? "w adlib" : "w";
    s.textContent = w.text;
    cur.append(s);
    words.push(s);
  }
}

// A long line at a big size: shrink it until it fits in two lines.
function refit() {
  root.style.setProperty("--fit", "1");
  let fit = 1;
  for (let i = 0; i < 6 && cur.scrollHeight > cur.clientHeight + 1; i++) {
    fit *= 0.88;
    root.style.setProperty("--fit", fit.toFixed(3));
  }
}

function setLit(index, progress) {
  if (index !== litIndex) {
    for (let i = 0; i < words.length; i++) {
      words[i].classList.toggle("sung", i < index || (i === index && progress >= 1));
      words[i].classList.toggle("now", i === index && progress < 1);
    }
    litIndex = index;
    lastP = -1;
  }
  if (index >= 0 && index < words.length && progress < 1) {
    const p = Math.round(progress * 100) / 100;
    if (p !== lastP) {
      words[index].style.setProperty("--p", String(p));
      lastP = p;
    }
  } else if (index >= 0 && index < words.length && progress >= 1 && !words[index].classList.contains("sung")) {
    words[index].classList.remove("now");
    words[index].classList.add("sung");
  }
}

function applyLook() {
  const a = accentFor(ag.track, ag.settings).color || "";
  if (a !== accent) {
    accent = a;
    if (a) root.style.setProperty("--accent", a);
    else root.style.removeProperty("--accent");
  }
  const f = lyricsFamily(lyricsFont(ag.settings)) || "";
  if (f !== family) {
    family = f;
    if (f) $("panel").style.fontFamily = f;
    else $("panel").style.removeProperty("font-family");
    shownKey = "";
  }
}

function render() {
  const track = ag.track;
  const f = frameAt(track, ag.lyrics, ag.livePositionMs());
  // A reconnect with no track has to redraw too: the key carries the connection (model.js).
  const key = renderKey(f, track, ag.connected);
  if (key !== shownKey) {
    shownKey = key;
    cur.className = "line cur";
    next.className = "line next";
    if (f.mode === "empty") {
      const emptyText = statusOf({ connected: ag.connected }).text;
      plainLine(emptyText);
      cur.classList.add("title");
      next.textContent = "";
      words = [];
      status.set(emptyText);
    } else if (f.mode === "title") {
      plainLine(track.title || "");
      cur.classList.add("title");
      next.classList.add("sub");
      next.textContent = [track.artist, f.note].filter(Boolean).join(" · ");
      words = [];
      status.set(statusLine({ title: track.title, artist: track.artist, text: f.note }));
    } else {
      const lines = f.lines;
      if (f.current >= 0) {
        buildLine(lines[f.current]);
        next.textContent = textOf(lines, f.next);
        // The line the window is showing, said once as it starts: never one announcement a word.
        status.set(textOf(lines, f.current));
      } else {
        // No line to draw: a gap between two lines, the wait for the song's first, or the outro
        // after its last. The dots hold the window until the song moves on, and the same dots are
        // what a screen reader hears (Constellation's gap).
        plainLine(GAP);
        words = [];
        next.textContent = "";
        status.set(GAP);
      }
    }
    refit();
  }
  if (f.mode === "lines" && f.current >= 0) setLit(f.wordIndex, f.wordProgress);
}

// -- the loop: only while playing and visible -----------------------------------------

const gate = frameGate();
const loop = startVisibleLoop((now) => {
  if (gate(now)) render();
}, { wanted: () => Boolean(ag.playback && ag.playback.playing) && document.visibilityState === "visible" });

function wake() {
  if (document.visibilityState === "hidden") return;
  applyLook();
  render();
  loop.sync();
}

for (const ev of ["track", "playback", "lyrics", "settings", "status"]) ag.on(ev, wake);
document.addEventListener("visibilitychange", wake);
new ResizeObserver(() => refit()).observe($("text")); // cheap while the corner is dragged
wake();
