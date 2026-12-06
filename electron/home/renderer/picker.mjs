// The view picker: a popover under (or above) a screen's button, listing every view
// with its drawing. Keep it in the top layer until the closing fade finishes.

import { previewEl } from "./previews.mjs";
import { setupViewOptions } from "./model.mjs";

const CHECK = '<svg class="check" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.4l2.6 2.6L11 4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let box = null;
let anchor = null;
let motion = null;
let animations = [];

function ensureBox() {
  if (box) return box;
  box = document.createElement("div");
  box.className = "picker";
  box.setAttribute("popover", "manual");
  box.setAttribute("role", "menu");
  document.addEventListener("pointerdown", (ev) => {
    if (anchor && !anchor.contains(ev.target) && !box.contains(ev.target)) closePicker();
  });
  document.addEventListener("keydown", (ev) => {
    if (anchor && ev.key === "Escape") {
      ev.preventDefault();
      closePicker({ restoreFocus: true });
    }
  });
  document.addEventListener("focusin", (ev) => {
    if (anchor && !anchor.contains(ev.target) && !box.contains(ev.target)) closePicker();
  });
  box.addEventListener("keydown", (ev) => {
    if (ev.key === "Tab") {
      closePicker({ restoreFocus: true });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
    const items = [...box.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    const next = ev.key === "Home" ? items[0] : ev.key === "End" ? items.at(-1)
      : items[(i + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    if (next) next.focus();
    ev.preventDefault();
  });
  document.body.append(box);
  return box;
}

// Open the picker for one screen. button: the screen's button (the picker sits by it);
// current: its view; art: the cover's URL; label: "Screen 1"; onPick(view).
export function openPicker(button, { current, art = null, label = "", onPick, homeMotion }) {
  const el = ensureBox();
  if (anchor === button) {
    closePicker({ restoreFocus: true });
    return;
  }
  closePicker({ instant: true });
  motion = homeMotion;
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
      closePicker({ restoreFocus: true });
      if (o.value !== current) onPick(o.value);
    });
    el.append(b);
  }
  anchor = button;
  button.setAttribute("aria-expanded", "true");
  el.inert = false;
  el.style.maxHeight = "";
  el.showPopover();
  const { left, top, below, clip, maxHeight } = pickerPlacement(
    button.getBoundingClientRect(), el.offsetWidth, el.offsetHeight, innerWidth, innerHeight,
  );
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.maxHeight = `${maxHeight}px`;
  const radius = getComputedStyle(el).borderTopLeftRadius;
  animations.push(motion.animate(el, [
    { clipPath: clip, opacity: 0 },
    { clipPath: `inset(0px round ${radius})`, opacity: 1 },
  ], 520, { fill: "backwards" }));
  if (!motion.reduced) {
    const items = [...el.children];
    for (const [i, item] of (below ? items : items.reverse()).entries()) {
      animations.push(motion.animate(item, [
        { opacity: 0, transform: `translateY(${below ? -5 : 6}px)` },
        { opacity: 1, transform: "translateY(0)" },
      ], 250, { delay: 45 + i * 18, fill: "backwards" }));
    }
  }
  const on = el.querySelector('[aria-checked="true"]') || el.querySelector("button");
  if (on) on.focus();
}

// Start the reveal at the edge nearest the trigger, even when the menu has to
// move sideways or scroll to fit inside the window.
export function pickerPlacement(button, width, height, viewportWidth, viewportHeight) {
  const pad = 8, gap = 6;
  const left = Math.max(pad, Math.min(button.left, viewportWidth - width - pad));
  const aboveRoom = button.top - gap - pad;
  const belowRoom = viewportHeight - pad - button.bottom - gap;
  const below = belowRoom >= height || belowRoom > aboveRoom;
  const maxHeight = Math.max(0, below ? belowRoom : aboveRoom);
  const visibleHeight = Math.min(height, maxHeight);
  const top = below ? button.bottom + gap : button.top - gap - visibleHeight;
  const pillHeight = Math.min(visibleHeight, button.bottom - button.top);
  const pillLeft = Math.max(0, Math.min(width - 24, button.left - left));
  const pillRight = Math.min(width, Math.max(pillLeft + 24, button.right - left));
  const space = visibleHeight - pillHeight;
  const clip = `inset(${below ? 0 : space}px ${width - pillRight}px ${below ? space : 0}px ${pillLeft}px round ${pillHeight / 2}px)`;
  return { left, top, below, clip, maxHeight };
}

export function closePicker({ instant = false, restoreFocus = false } = {}) {
  if (!box?.matches(":popover-open") || (!anchor && !instant)) return;
  const button = anchor;
  const opacity = getComputedStyle(box).opacity;
  anchor = null;
  button?.setAttribute("aria-expanded", "false");
  if (restoreFocus) button?.focus({ preventScroll: true });
  box.inert = true;
  if (instant) {
    for (const animation of animations) animation.cancel();
    animations = [];
    box.hidePopover();
    return;
  }
  // Freeze the opening shape and stagger if the user dismisses mid-reveal.
  // The close itself always animates opacity alone.
  for (const animation of animations) {
    if (animation.playState === "running") animation.pause();
  }
  const fade = motion.animate(box, [{ opacity }, { opacity: 0 }], 140, { easing: "ease-in" });
  animations.push(fade);
  fade.onfinish = () => {
    if (animations.at(-1) !== fade) return;
    box.hidePopover();
    for (const animation of animations) animation.cancel();
    animations = [];
  };
}
