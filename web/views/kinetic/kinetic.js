import { AfterglowClient } from "../../shared/client.js";
import { timingAt } from "../../shared/timing.js";
import { loadIconData, iconFor } from "../../shared/icons.js";

const ag = new AfterglowClient();
loadIconData().catch(() => {}); // icons are optional

const stage = document.getElementById("stage");
const wordsEl = document.getElementById("words");
const card = document.getElementById("card");
const cardTitle = document.getElementById("card-title");
const cardArtist = document.getElementById("card-artist");

let shownKey = null;   // which word is on screen
let stageOn = false;
let cardOn = false;
let cardText = "";
let lastColor = "";

function makeRow(cls, word, withIcon) {
  const row = document.createElement("div");
  row.className = "row " + cls;
  const fit = document.createElement("div");
  fit.className = "fit";
  if (withIcon) {
    const src = iconFor(word);
    if (src) {
      const i = document.createElement("span");
      i.className = "icon";
      i.style.setProperty("--icon", `url("../../shared/${src}")`);
      fit.appendChild(i);
    }
  }
  const t = document.createElement("span");
  t.textContent = word;
  fit.appendChild(t);
  row.appendChild(fit);
  return { row, fit };
}

// Shrink a row so it never exceeds the viewport width.
function fitRow(row, fit) {
  const max = window.innerWidth * 0.92;
  const w = fit.scrollWidth;
  const s = w > max ? max / w : 1;
  fit.style.transform = s < 1 ? `scale(${s})` : "";
  row.style.height = fit.getBoundingClientRect().height + "px";
}

function render(words, idx) {
  wordsEl.textContent = "";
  for (let i = Math.max(0, idx - 2); i < idx; i++) {
    const { row, fit } = makeRow(idx - i === 1 ? "prev p1" : "prev p2", words[i].text, false);
    wordsEl.appendChild(row);
    fitRow(row, fit);
  }
  const { row, fit } = makeRow("cur pop", words[idx].text, true);
  wordsEl.appendChild(row);
  fitRow(row, fit);
}

function showCard(track, on) {
  if (on && track) {
    const text = track.title + "\n" + track.artist;
    if (text !== cardText) {
      cardText = text;
      cardTitle.textContent = track.title || "";
      cardArtist.textContent = track.artist || "";
    }
  }
  if (on !== cardOn) { cardOn = on; card.classList.toggle("on", on); }
}

function frame() {
  requestAnimationFrame(frame);
  const track = ag.track;
  const color = (track && track.color) || "#ffffff";
  if (color !== lastColor) {
    lastColor = color;
    document.documentElement.style.setProperty("--accent", color);
  }

  const lyr = ag.lyrics;
  const synced = !!track && !!lyr && lyr.track_id === track.id && lyr.status === "synced";

  let wantStage = false;
  if (synced) {
    const t = timingAt(ag.syncedLines, ag.livePositionMs());
    if (t.inLine && t.word && !t.gap) {
      wantStage = true;
      const key = `${track.id}|${t.lineIndex}|${t.wordIndex}`;
      if (key !== shownKey) {
        shownKey = key;
        render(t.words, t.wordIndex);
      }
    }
  }
  if (wantStage !== stageOn) {
    stageOn = wantStage;
    stage.classList.toggle("on", wantStage);
    if (!wantStage) shownKey = null; // next word pops in again
  }

  // Anything without timed words (loading, plain, instrumental, not_found)
  // shows a dim title card instead.
  showCard(track, !!track && !synced);
}
requestAnimationFrame(frame);

window.addEventListener("keydown", (e) => {
  if (e.key === "[") ag.setOffset(ag.lyricsOffsetMs - 50);
  else if (e.key === "]") ag.setOffset(ag.lyricsOffsetMs + 50);
});
