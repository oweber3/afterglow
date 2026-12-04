// Hides the mouse cursor after a period without movement; shows it again at once on activity.
// A window event `afterglow:hold-awake` with detail {hold: true} keeps it awake (no idle) until
// a matching {hold: false}; holds count, so each opener releases its own (quickpanel.js uses it).
const STYLE_ID = "afterglow-cursor-style";
const RULE = ".cursor-idle, .cursor-idle * { cursor: none !important; }";
const EVENTS = ["mousemove", "mousedown", "wheel"];

export function autoHideCursor({ idleMs = 2000, target = globalThis.document?.documentElement } = {}) {
  const doc = target.ownerDocument || globalThis.document;
  const win = doc.defaultView || globalThis.window;
  if (!(doc.getElementById && doc.getElementById(STYLE_ID))) {
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = RULE;
    (doc.head || doc.documentElement).appendChild(style);
  }
  let idle = false;
  let timer = null;

  function set(v) {
    if (idle === v) return;
    idle = v;
    target.classList.toggle("cursor-idle", v);
    win.dispatchEvent(new CustomEvent("afterglow:idle", { detail: { idle: v } }));
  }
  function clear() { if (timer !== null) { clearTimeout(timer); timer = null; } }
  let holds = 0;
  function arm() { clear(); if (holds > 0) return; timer = setTimeout(() => { timer = null; set(true); }, idleMs); }
  function activity() { set(false); arm(); }
  function leave() { clear(); set(false); }
  function hold(e) {
    holds = Math.max(0, holds + (e && e.detail && e.detail.hold ? 1 : -1));
    set(false);
    arm();
  }

  for (const e of EVENTS) win.addEventListener(e, activity, { passive: true });
  doc.addEventListener("mouseleave", leave);
  win.addEventListener("afterglow:hold-awake", hold);
  arm();

  return {
    isIdle: () => idle,
    dispose() {
      clear();
      for (const e of EVENTS) win.removeEventListener(e, activity);
      doc.removeEventListener("mouseleave", leave);
      win.removeEventListener("afterglow:hold-awake", hold);
      set(false);
    },
  };
}
