import { timedLines } from "./lyricstatus.js";
import { lineIndexAt } from "./timing.js";
import { loadUITokens } from "./tokens.js";

function ensureStyle(doc) {
  if (doc.getElementById("ag-karaoke-style")) return;
  loadUITokens(doc);
  const style = doc.createElement("style");
  style.id = "ag-karaoke-style";
  style.textContent = `
.ag-karaoke {
  position: fixed; z-index: 990; pointer-events: none;
  bottom: calc(var(--ag-cb-space-bottom, 0px) + 3vh); left: 50%; transform: translateX(-50%);
  width: max-content; max-width: 88vw; box-sizing: border-box; padding: .38em .9em;
  background: var(--ag-black-80); border-radius: var(--ag-radius-0-5em);
  font: 600 clamp(14px, 3.5vmin, 56px)/1.3 var(--ag-font-player);
  text-align: center; text-wrap: balance; overflow-wrap: anywhere; color: var(--ag-white-85);
}
.ag-karaoke > :last-child { font-size: .85em; color: var(--ag-white-60); }
`;
  doc.head.appendChild(style);
}

// Bring the first line back just before the vocals resume after an instrumental.
export function karaokeLines(lines, ms) {
  const i = lineIndexAt(lines, ms);
  const active = lines[i];
  const current = active && ms < active.end_ms ? active.text.trim() : "";
  let j = i + 1;
  while (j < lines.length && !lines[j].text.trim()) j++;
  const next = lines[j];
  return [current, next && next.start_ms - ms <= (current ? 8000 : 4000) ? next.text.trim() : ""];
}

export function mountKaraoke(ag, key, doc, win) {
  let caption, current, next, timer, lines;
  function clear() {
    win.clearTimeout(timer);
    caption?.remove();
    caption = null;
  }
  function sync() {
    if (ag.settings?.[key] !== true || !ag.track || doc.hidden) {
      if (caption) clear();
      return;
    }
    lines ??= timedLines(ag.track, ag.lyrics, ag.syncedLines);
    if (!lines?.length) return clear();
    if (!caption) {
      ensureStyle(doc);
      caption = doc.createElement("div");
      caption.className = "ag-karaoke";
      current = doc.createElement("div");
      next = doc.createElement("div");
      current.dir = next.dir = "auto";
      caption.append(current, next);
      doc.body.append(caption);
    }
    const [now, ahead] = karaokeLines(lines, ag.livePositionMs());
    if (current.textContent !== now) current.textContent = now;
    if (next.textContent !== ahead) next.textContent = ahead;
    caption.hidden = !now && !ahead;
    win.clearTimeout(timer);
    if (ag.playback?.playing && ag.playback.rate !== 0) timer = win.setTimeout(sync, 80);
  }
  const offs = ["settings", "track", "lyrics", "playback"].map((event) => ag.on(event, () => {
    if (event === "track" || event === "lyrics") lines = null;
    sync();
  }));
  doc.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    clear();
    doc.removeEventListener("visibilitychange", sync);
    for (const off of offs) off();
  };
}
