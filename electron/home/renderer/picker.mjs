// The view picker: a popover under (or above) a screen's button, listing every view
// with its drawing. Clicking outside or Esc closes it (the browser's popover does that).

import { previewEl } from "./previews.mjs";
import { setupViewOptions } from "./model.mjs";

const CHECK = '<svg class="check" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.4l2.6 2.6L11 4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let box = null;
let anchor = null;
// The click on a screen's button closes its open picker (a click outside it) before the
// click itself arrives; remember that, so the click doesn't open it straight back.
let closed = { button: null, at: 0 };

function ensureBox() {
  if (box) return box;
  box = document.createElement("div");
  box.className = "picker";
  box.setAttribute("popover", "auto");
  box.setAttribute("role", "menu");
  box.addEventListener("toggle", (ev) => {
    if (ev.newState === "closed" && anchor) {
      closed = { button: anchor, at: performance.now() };
      anchor.setAttribute("aria-expanded", "false");
      anchor = null;
    }
  });
  box.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    const items = [...box.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    if (next) next.focus();
    ev.preventDefault();
  });
  document.body.append(box);
  return box;
}

// Open the picker for one screen. button: the screen's button (the picker sits by it);
// current: its view; art: the cover's URL; label: "Screen 1"; onPick(view).
export function openPicker(button, { current, art = null, label = "", onPick }) {
  const el = ensureBox();
  if (anchor === button && el.matches(":popover-open")) {
    el.hidePopover();
    return;
  }
  if (closed.button === button && performance.now() - closed.at < 300) return;
  el.replaceChildren();
  el.setAttribute("aria-label", label ? `Look for ${label}` : "Look");
  for (const o of setupViewOptions()) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(o.value === current));
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = o.label;
    b.append(previewEl(o.value, { art }), name);
    b.insertAdjacentHTML("beforeend", CHECK);
    b.addEventListener("click", () => {
      el.hidePopover();
      if (o.value !== current) onPick(o.value);
    });
    el.append(b);
  }
  if (anchor) anchor.setAttribute("aria-expanded", "false");
  anchor = button;
  button.setAttribute("aria-expanded", "true");
  el.showPopover();
  place(el, button);
  const on = el.querySelector('[aria-checked="true"]') || el.querySelector("button");
  if (on) on.focus();
}

// Under the button, or above it when there is no room below; inside the window.
function place(el, button) {
  const r = button.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight, pad = 8;
  const left = Math.min(Math.max(pad, r.left), innerWidth - w - pad);
  const below = r.bottom + 6;
  const top = below + h <= innerHeight - pad ? below : Math.max(pad, r.top - 6 - h);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

export function closePicker() {
  if (box && box.matches(":popover-open")) box.hidePopover();
}
