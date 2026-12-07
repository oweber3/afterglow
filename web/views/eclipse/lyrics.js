import { wordTimings } from "../../shared/timing.js";
import { fitTextSize, nextLyric } from "./text.js";

const ENTER = [{ opacity: 0, transform: "translateY(1.5vh)" }, { opacity: 1, transform: "translateY(0)" }];
const EXIT = [{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: "translateY(-.65vh)" }];
const FADE_IN = [{ opacity: 0 }, { opacity: 1 }];
const FADE_OUT = [{ opacity: 1 }, { opacity: 0 }];

function makeLayer(template, host) {
  const el = template.content.firstElementChild.cloneNode(true);
  host.append(el);
  return {
    el,
    current: el.querySelector(".lyric-current > span"),
    next: el.querySelector(".lyric-next > span"),
    words: [],
    animation: null,
  };
}

function putLine(layer, line) {
  const text = line?.text?.trim() || "";
  layer.current.textContent = text;
  layer.words = [];
  if (!text || !line.words?.length) return;

  // Fit and render the actual line, even when a source splits syllables or
  // punctuation into timed tokens. Leave unaligned text intact.
  const fragment = document.createDocumentFragment();
  const words = [];
  let cursor = 0;
  for (const word of wordTimings(line)) {
    const index = text.indexOf(word.text, cursor);
    if (index < 0) return;
    if (index > cursor) fragment.append(text.slice(cursor, index));
    const span = document.createElement("span");
    span.className = "lyric-word";
    span.textContent = word.text;
    fragment.append(span);
    words.push({ span, start: word.start_ms, end: word.end_ms, state: "" });
    cursor = index + word.text.length;
  }
  if (cursor < text.length) fragment.append(text.slice(cursor));
  layer.current.replaceChildren(fragment);
  layer.words = words;
}

function setActive(layer, active, reduced) {
  layer.animation?.cancel();
  layer.el.classList.toggle("on", active);
  layer.el.setAttribute("aria-hidden", String(!active));
  const frames = active ? (reduced ? FADE_IN : ENTER) : (reduced ? FADE_OUT : EXIT);
  layer.animation = layer.el.animate(frames, {
    duration: reduced ? 140 : active ? 380 : 210,
    easing: "cubic-bezier(.2,.65,.3,1)",
  });
}

export function createLyrics(host, template, status) {
  const layers = [makeLayer(template, host), makeLayer(template, host)];
  let active = null;
  let lastLines = null, lastLine = null, lastIndex = null;
  let width = innerWidth, height = innerHeight, scale = 1;

  function fit(el, preferred) {
    el.style.fontSize = preferred + "px";
    const size = fitTextSize(preferred, width, el.getBoundingClientRect().width);
    if (size !== preferred) el.style.fontSize = size + "px";
    return size;
  }

  function fitLayer(layer) {
    const size = fit(layer.current, height * .085 * scale);
    fit(layer.next, size * .48);
    layer.el.style.setProperty("--lyric-pitch", size * 1.12 + "px");  // follows the line size, so big text never touches the next line
  }

  function clear() {
    active = null;
    lastLines = lastLine = lastIndex = null;
    for (const layer of layers) {
      layer.animation?.cancel();
      layer.el.classList.remove("on");
      layer.el.setAttribute("aria-hidden", "true");
      layer.words = [];
    }
  }

  return {
    clear,
    layout(w, h, textScale) {
      width = w; height = h; scale = textScale;
      if (active) fitLayer(active);
    },
    reduceMotion() {
      for (const layer of layers) layer.animation?.cancel();
    },
    setStatus(note) {
      if (status.textContent === note) return;
      status.textContent = note;
      status.hidden = !note;
    },
    draw(lines, index, line, position, reduced) {
      if (lines !== lastLines || index !== lastIndex || line !== lastLine) {
        const next = nextLyric(lines, index);
        const previous = active;
        lastLines = lines; lastIndex = index; lastLine = line;
        if (line || next) {
          active = previous === layers[0] ? layers[1] : layers[0];
          putLine(active, line);
          active.next.textContent = next;
          fitLayer(active);
          setActive(active, true, reduced);
        } else {
          active = null;
        }
        if (previous) setActive(previous, false, reduced);
      }
      if (!active) return;
      for (const word of active.words) {
        const state = position >= word.end ? "done" : position >= word.start ? "current" : "";
        if (state === word.state) continue;
        word.span.classList.remove("current", "done");
        if (state) word.span.classList.add(state);
        word.state = state;
      }
    },
  };
}
