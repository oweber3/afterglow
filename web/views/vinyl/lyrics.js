// The words on the wall: one line at a time, the ink soaking in as each word is sung.
import { wordTimings } from "../../shared/timing.js";

const SOFT = 70;   // width of the fading edge, in % of the word (vinyl.css)

// Where the edge has got to in a word `progress` through (0..1): from nothing inked to all of it.
export const inkEdge = (progress) => Math.max(0, Math.min(1, progress)) * (100 + SOFT);

// The largest size, from `wanted` down to `least`, whose text is no taller than `room`.
export function fitSize(wanted, least, room, heightAt) {
  let size = wanted;
  while (size > least && heightAt(size) > room) size = Math.max(least, size * .93);
  return size;
}

export function createWall(elements) {
  let front = 0, line, note = "", words = [];
  let wanted = 60, least = 16, room = 200;

  function fit() {
    const el = elements[front];
    const size = fitSize(wanted, Math.min(least, wanted), room, (px) => {
      el.style.setProperty("--lyric-size", `${px.toFixed(1)}px`);
      return el.getBoundingClientRect().height;
    });
    el.style.setProperty("--lyric-size", `${size.toFixed(1)}px`);
  }

  function turnOver() {
    elements[front].classList.remove("on");
    front = 1 - front;
    const el = elements[front];
    el.classList.add("on");
    el.replaceChildren();
    words = [];
    return el;
  }

  return {
    layout(size, height, minimum) {
      wanted = size; room = height; least = minimum;
      fit();
    },
    refit: fit,
    // A message, or the dots of a gap, in place of a line.
    say(text) {
      if (line === null && note === text) return;
      line = null; note = text;
      const el = turnOver();
      el.classList.add("note");
      el.textContent = text;
      fit();
    },
    show(next, position) {
      if (next !== line) {
        line = next; note = "";
        const el = turnOver();
        el.classList.remove("note");
        wordTimings(next).forEach((word, i) => {
          if (i) el.append(" ");
          const span = document.createElement("span");
          span.className = "word";
          span.textContent = word.text;
          el.append(span);
          words.push({ span, start: word.start_ms, end: word.end_ms, state: "" });
        });
        fit();
      }
      for (const word of words) {
        const state = position >= word.end ? "sung" : position >= word.start ? "now" : "";
        if (state !== word.state) {
          word.span.className = state ? `word ${state}` : "word";
          word.state = state;
        }
        if (state === "now") {
          word.span.style.setProperty("--edge", `${inkEdge((position - word.start) / (word.end - word.start || 1)).toFixed(1)}%`);
        }
      }
    },
  };
}
