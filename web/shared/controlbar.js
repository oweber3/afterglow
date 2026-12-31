// Hover player bar for lyric views: appears on mouse activity (via cursor.js's
// `afterglow:idle` event) and fades out when idle. Pure helpers are exported at
// the top so they can be unit-tested in Node without a browser.
import { accentFor, controlBarPrefs, CONTROLBAR_HIDE_MS } from "./prefs.js";
import { frameGate } from "./framecap.js";
import { loadUITokens } from "./tokens.js";
// Each view's display name (the one list, shared with the settings window and the quick panel).
import VIEW_OPTIONS from "./data/viewoptions.json" with { type: "json" };

const STYLE_ID = "afterglow-controlbar-style";
const PENDING_SEEK_MS = 1500;
const PENDING_SEEK_SETTLE_MS = 80;
const PENDING_SEEK_MATCH_MS = 1500;
const SEEK_KEY_STEP_MS = 5000;   // Arrow keys on the progress slider: the views' own 5 s step
const SEEK_PAGE_STEP_MS = 30000; // Page Up / Page Down
const LONG_PRESS_MS = 500;
const POP_IDLE_MS = 3000;
const WAKE_THROTTLE_MS = 100;
const VOLUME_SEND_MS = 100;   // about 10 volume messages a second while dragging
const VOLUME_STEP = 0.05;     // one wheel notch or arrow key
const VOLUME_BUSY_MS = 800;   // after the user's last volume input the player's echo does not move the slider

const ICONS = {
  previous:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6.4v11.2c0 .7-.8 1.1-1.4.7l-8-5.6c-.5-.4-.5-1.1 0-1.5l8-5.6c.6-.4 1.4 0 1.4.7Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="4.6" y="5.5" width="2.4" height="13" rx="1.2" fill="currentColor"/></svg>',
  play:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.4C8.9 4.3 8 4.8 8 5.6Z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.3" fill="currentColor"/></svg>',
  next:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6.4v11.2c0 .7.8 1.1 1.4.7l8-5.6c.5-.4.5-1.1 0-1.5l-8-5.6C6.8 5.3 6 5.7 6 6.4Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="17" y="5.5" width="2.4" height="13" rx="1.2" fill="currentColor"/></svg>',
  shuffle:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h3.2c1.5 0 2.9.8 3.7 2l4.2 6c.8 1.2 2.2 2 3.7 2H20M3 17h3.2c1.5 0 2.9-.8 3.7-2M14.1 9c.8-1.2 2.2-2 3.7-2H20M17.5 4.5 20 7l-2.5 2.5M17.5 14.5 20 17l-2.5 2.5"/></svg>',
  repeat:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v-1a4 4 0 0 1 4-4h11M16 4l3.5 3-3.5 3M20 12v1a4 4 0 0 1-4 4H5M8 14l-3.5 3L8 20"/></svg>',
  views:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="2" fill="currentColor"/><rect x="13" y="4" width="7" height="7" rx="2" fill="currentColor"/><rect x="4" y="13" width="7" height="7" rx="2" fill="currentColor"/><rect x="13" y="13" width="7" height="7" rx="2" fill="currentColor"/></svg>',
  volumeMute:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4H4Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><path d="m16 9.5 5 5m0-5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  volumeLow:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4H4Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  volumeHigh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4H4Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};

const CSS = `
.ag-cb {
  --ag-cb-accent: var(--ag-white);
  --ag-cb-btn: clamp(30px, 4.4vmin, 66px);
  --ag-cb-big: clamp(42px, 6.2vmin, 92px);
  --ag-cb-extra: clamp(28px, 3.7vmin, 54px);
  --ag-cb-track-w: clamp(130px, 24vmin, 380px);
  position: fixed;
  left: 50%;
  bottom: 4vh;
  z-index: 1000;
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-8), 1.4vmin, var(--ag-space-22));
  max-width: calc(100vw - 4vmin);
  box-sizing: border-box;
  padding: clamp(var(--ag-space-6), 0.9vmin, var(--ag-space-14)) clamp(var(--ag-space-14), 2vmin, var(--ag-space-30));
  border-radius: var(--ag-radius-bar);
  /* light glass: faint tint, real blur, thin ring; a soft shadow keeps it readable on bright backgrounds */
  background: var(--ag-floating-bar-fill);
  background-image: var(--ag-glass-sheen); /* liquid glass: a faint sheen and a lit top edge (the rim) */
  backdrop-filter: var(--ag-floating-bar-backdrop);
  -webkit-backdrop-filter: var(--ag-floating-bar-backdrop);
  border: 0;
  box-shadow: var(--ag-floating-bar-ring), var(--ag-glass-rim), var(--ag-player-bar-shadow);
  color: var(--ag-white);
  font-family: var(--ag-font-player);
  user-select: none;
  -webkit-user-select: none;
  opacity: 0;
  /* hidden, not just transparent: an invisible bar would still pay for its backdrop blur on every
     frame of the view behind it (a full extra pass on the GPU). visibility switches discretely and
     stays visible for the whole fade in either direction, so the fades look exactly as before. */
  visibility: hidden;
  pointer-events: none;
  transform: translate3d(-50%, 0.8vmin, 0);
  transition: opacity 200ms ease, transform 200ms ease, visibility 200ms;
  will-change: opacity, transform;
}
/* at the top of the screen instead of the bottom (controlbar_position) */
.ag-cb.ag-cb-top {
  bottom: auto;
  top: var(--ag-cb-top, 4vh);
  transition: opacity 200ms ease, transform 200ms ease, top 200ms ease, visibility 200ms;
}
.ag-cb.ag-cb-top:not(.ag-cb-visible):not(.ag-cb-reduced) { transform: translate3d(-50%, -0.8vmin, 0); }
/* smaller, without the time text (controlbar_size) */
.ag-cb.ag-cb-compact {
  --ag-cb-btn: clamp(24px, 3.3vmin, 50px);
  --ag-cb-big: clamp(34px, 4.8vmin, 70px);
  --ag-cb-extra: clamp(22px, 2.9vmin, 42px);
  --ag-cb-track-w: clamp(90px, 16vmin, 260px);
  gap: clamp(var(--ag-space-6), 1vmin, var(--ag-space-14));
  padding: clamp(var(--ag-space-4), 0.6vmin, var(--ag-space-10)) clamp(var(--ag-space-10), 1.4vmin, var(--ag-space-22));
}
.ag-cb.ag-cb-compact .ag-cb-time { display: none; }
.ag-cb *, .ag-cb *::before, .ag-cb *::after { box-sizing: border-box; }
.ag-cb [hidden] { display: none !important; }
.ag-cb.ag-cb-visible {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translate3d(-50%, 0, 0);
}
/* The keyboard's reveal (Tab): the bar has to be in the tab order in the very task the key goes down,
   because the browser picks the next focus target before the next frame. A visibility transition
   still reads hidden at its start, so it is dropped here; the opacity fade (and the top bar's slide)
   stay. Any mouse activity takes the class off again. */
.ag-cb.ag-cb-visible.ag-cb-keyboard {
  transition: opacity 200ms ease, transform 200ms ease;
}
.ag-cb.ag-cb-top.ag-cb-visible.ag-cb-keyboard {
  transition: opacity 200ms ease, transform 200ms ease, top 200ms ease;
}
.ag-cb.ag-cb-reduced,
.ag-cb.ag-cb-reduced.ag-cb-top {
  transform: translate3d(-50%, 0, 0);
  transition: opacity 200ms ease, visibility 200ms;
}
@media (prefers-reduced-motion: reduce) {
  .ag-cb,
  .ag-cb.ag-cb-top,
  .ag-cb.ag-cb-top:not(.ag-cb-visible) {
    transform: translate3d(-50%, 0, 0);
    transition: opacity 200ms ease, visibility 200ms;
  }
}
.ag-cb-buttons {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-2), 0.45vmin, var(--ag-space-6));
  flex: none;
}
.ag-cb-btn {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--ag-cb-btn);
  height: var(--ag-cb-btn);
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: var(--ag-radius-circle);
  background: transparent;
  color: var(--ag-white-85);
  cursor: pointer;
  flex: none;
  -webkit-tap-highlight-color: transparent;
  transition: background 160ms ease, color 160ms ease, transform 140ms ease, box-shadow 200ms ease;
}
.ag-cb-btn svg {
  display: block;
  width: 56%;
  height: 60%;
  pointer-events: none;
}
.ag-cb-btn:hover {
  background: var(--ag-white-17);
  color: var(--ag-white);
}
.ag-cb-btn:active { transform: scale(0.92); }
.ag-cb-btn:focus { outline: none; }
.ag-cb-btn:focus-visible {
  outline: 2px solid var(--ag-cb-accent);
  outline-offset: 2px;
}
.ag-cb-btn.ag-cb-play {
  width: var(--ag-cb-big);
  height: var(--ag-cb-big);
  margin: 0 clamp(var(--ag-space-2), 0.5vmin, var(--ag-space-8));
  background: var(--ag-play-fill);
  color: var(--ag-play-ink);
  box-shadow:
    0 0 2.4vmin color-mix(in srgb, var(--ag-cb-accent) 60%, transparent),
    var(--ag-play-disc-shadow);
}
.ag-cb-btn.ag-cb-play svg { width: 46%; height: 46%; }
.ag-cb-btn.ag-cb-play:hover {
  background: var(--ag-play-fill);
  color: var(--ag-black);
  transform: scale(1.05);
  box-shadow:
    0 0 3.4vmin color-mix(in srgb, var(--ag-cb-accent) 80%, transparent),
    var(--ag-play-disc-shadow);
}
.ag-cb-btn.ag-cb-play:active {
  background: var(--ag-play-pressed);
  transform: scale(0.93);
}
.ag-cb-btn.ag-cb-play:focus-visible { outline-color: var(--ag-white); }
.ag-cb-btn.ag-cb-extra {
  width: var(--ag-cb-extra);
  height: var(--ag-cb-extra);
  background: var(--ag-white-08);
  box-shadow: var(--ag-quick-glass-ring);
}
.ag-cb-btn.ag-cb-extra svg { width: 56%; height: 56%; }
.ag-cb-btn.ag-cb-extra:hover { background: var(--ag-white-17); }
/* a toggle (addButton's pressed): a white disc with a dark icon while on, like the play button */
.ag-cb-btn.ag-cb-extra[aria-pressed="true"],
.ag-cb-btn.ag-cb-extra[aria-pressed="true"]:hover {
  background: var(--ag-play-fill);
  color: var(--ag-play-ink);
}
/* shuffle and repeat: small, no disc; lit (and dotted) while on */
.ag-cb-btn.ag-cb-mode {
  width: var(--ag-cb-extra);
  height: var(--ag-cb-extra);
  color: var(--ag-white-60);
}
.ag-cb-btn.ag-cb-mode svg { width: 62%; height: 62%; }
.ag-cb-btn.ag-cb-mode:hover { color: var(--ag-white); }
.ag-cb-btn.ag-cb-mode.ag-cb-on { color: var(--ag-white); }
.ag-cb-btn.ag-cb-mode.ag-cb-on::after {
  content: "";
  position: absolute;
  left: 50%;
  bottom: 6%;
  width: clamp(3px, 0.4vmin, 5px);
  height: clamp(3px, 0.4vmin, 5px);
  margin-left: calc(-0.5 * clamp(3px, 0.4vmin, 5px));
  border-radius: var(--ag-radius-circle);
  background: var(--ag-cb-accent);
}
.ag-cb-badge {
  position: absolute;
  right: 12%;
  top: 12%;
  display: grid;
  place-items: center;
  min-width: 1.15em;
  height: 1.15em;
  border-radius: var(--ag-radius-pill);
  background: var(--ag-white);
  color: var(--ag-play-ink);
  font: 700 clamp(8px, 1vmin, 11px)/1 var(--ag-font-player);
  pointer-events: none;
}
.ag-cb.ag-cb-reduced .ag-cb-btn,
.ag-cb.ag-cb-reduced .ag-cb-btn:hover,
.ag-cb.ag-cb-reduced .ag-cb-btn:active { transform: none; }
@media (prefers-reduced-motion: reduce) {
  .ag-cb-btn,
  .ag-cb-btn:hover,
  .ag-cb-btn:active { transform: none; }
}
.ag-cb-progress {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-6), 0.9vmin, var(--ag-space-11));
  flex: 1 1 auto;
  min-width: 0;
}
.ag-cb-time {
  flex: none;
  min-width: 3.4ch;
  font-size: var(--ag-text-player-time);
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.01em;
  color: var(--ag-selected-fill);
  text-shadow: 0 1px 3px var(--ag-black-35);
  font-variant-numeric: tabular-nums;
}
.ag-cb-elapsed { text-align: right; }
.ag-cb-total { text-align: left; }
.ag-cb-progress.ag-cb-dragging .ag-cb-elapsed { color: var(--ag-white); }
.ag-cb-hit {
  position: relative;
  width: var(--ag-cb-track-w);
  max-width: 100%;
  flex: 1 1 var(--ag-cb-track-w);
  min-width: clamp(72px, 12vmin, 140px);
  padding: clamp(var(--ag-space-8), 1.1vmin, var(--ag-space-14)) 0;
  margin: calc(-1 * clamp(var(--ag-space-8), 1.1vmin, var(--ag-space-14))) 0;
  touch-action: none;
  cursor: default;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit { cursor: pointer; }
/* the seek slider is a focus stop of its own (Tab): a ring over the lyrics, and the thumb held
   out while the keyboard is on it, so the position being moved is visible */
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus { outline: none; }
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible {
  outline: 2px solid var(--ag-cb-accent);
  outline-offset: 2px;
  border-radius: var(--ag-radius-pill);
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible .ag-cb-thumb { opacity: 1; }
.ag-cb-track {
  position: relative;
  width: 100%;
  height: clamp(4px, 0.48vmin, 6px);
  border-radius: var(--ag-radius-pill);
  background: var(--ag-slider-track);
  overflow: hidden;
  transition: transform 160ms ease;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible .ag-cb-track,
.ag-cb-progress.ag-cb-dragging .ag-cb-track {
  transform: scaleY(1.45);
}
.ag-cb.ag-cb-reduced .ag-cb-track,
.ag-cb.ag-cb-reduced .ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
.ag-cb.ag-cb-reduced .ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible .ag-cb-track,
.ag-cb.ag-cb-reduced .ag-cb-progress.ag-cb-dragging .ag-cb-track {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .ag-cb-track,
  .ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-track,
  .ag-cb-progress.ag-cb-seekable .ag-cb-hit:focus-visible .ag-cb-track,
  .ag-cb-progress.ag-cb-dragging .ag-cb-track { transform: none; }
}
.ag-cb-fill {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--ag-slider-fill);
  transform-origin: 0 50%;
  transform: scaleX(0);
  will-change: transform;
}
.ag-cb-thumb {
  position: absolute;
  left: 0;
  top: 50%;
  width: clamp(10px, 1.25vmin, 14px);
  height: clamp(10px, 1.25vmin, 14px);
  margin: calc(-0.5 * clamp(var(--ag-space-10), 1.25vmin, var(--ag-space-14))) 0 0 calc(-0.5 * clamp(var(--ag-space-10), 1.25vmin, var(--ag-space-14)));
  border-radius: var(--ag-radius-circle);
  background: var(--ag-white);
  box-shadow:
    0 0 1.2vmin color-mix(in srgb, var(--ag-cb-accent) 80%, transparent),
    var(--ag-settings-switch-shadow);
  opacity: 0;
  pointer-events: none;
  will-change: transform, opacity;
  transition: opacity 150ms ease;
}
.ag-cb-progress.ag-cb-seekable .ag-cb-hit:hover .ag-cb-thumb,
.ag-cb-progress.ag-cb-dragging .ag-cb-thumb { opacity: 1; }
.ag-cb-sep {
  width: 1px;
  height: clamp(18px, 2.2vmin, 26px);
  background: var(--ag-line-strong);
  flex: none;
}
.ag-cb-extras {
  display: flex;
  align-items: center;
  gap: clamp(var(--ag-space-4), 0.6vmin, var(--ag-space-8));
  flex: none;
}
/* the view menu and the volume slider: a small pop-up over (or, at the top, under) its button, in
   the bar's own glass (sheen and lit rim); the fill stays near-opaque because a pop-up inside the
   bar cannot blur what is behind the bar. It grows out of its button with a spring. */
.ag-cb-wrap { position: relative; display: flex; flex: none; }
.ag-cb-pop {
  position: absolute;
  left: 50%;
  bottom: calc(100% + clamp(14px, 2.2vmin, 28px));
  z-index: 2;
  transform: translateX(-50%);
  box-sizing: border-box;
  padding: var(--ag-space-0-375em);
  border-radius: var(--ag-radius-1-25em);
  background: var(--ag-glass-sheen), var(--ag-quick-menu-fill);
  -webkit-backdrop-filter: var(--ag-quick-menu-backdrop);
  backdrop-filter: var(--ag-quick-menu-backdrop);
  box-shadow: var(--ag-floating-bar-ring), var(--ag-glass-rim), var(--ag-quick-menu-shadow);
  color: var(--ag-white);
  font: 400 var(--ag-text-quick)/1.25 var(--ag-font-system);
  text-align: left;
  text-shadow: 0 1px 2px var(--ag-black-25);
  white-space: nowrap;
  transform-origin: 50% 100%;
  animation: ag-cb-pop-in 420ms var(--ag-ease-spring) both;
}
.ag-cb.ag-cb-top .ag-cb-pop { bottom: auto; top: calc(100% + clamp(14px, 2.2vmin, 28px)); }
.ag-cb.ag-cb-top .ag-cb-pop { transform-origin: 50% 0; animation-name: ag-cb-pop-in-top; }
@keyframes ag-cb-pop-in {
  from { opacity: 0; transform: translateX(-50%) translateY(0.6em) scale(0.86); }
  40% { opacity: 1; }
}
@keyframes ag-cb-pop-in-top {
  from { opacity: 0; transform: translateX(-50%) translateY(-0.6em) scale(0.86); }
  40% { opacity: 1; }
}
.ag-cb-menu-item {
  display: flex;
  align-items: center;
  gap: var(--ag-space-0-5em);
  width: 100%;
  min-height: 2.1em;
  margin: 0;
  padding: 0 var(--ag-space-1em) 0 var(--ag-space-0-5em);
  border: 0;
  border-radius: var(--ag-radius-pill);
  background: transparent;
  color: var(--ag-white);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 150ms ease;
  /* the looks settle in one after another as the menu opens */
  animation: ag-cb-item-in 520ms var(--ag-ease-spring) calc(70ms + var(--k, 0) * 28ms) backwards;
}
.ag-cb.ag-cb-top .ag-cb-menu-item { animation-name: ag-cb-item-in-top; }
@keyframes ag-cb-item-in { from { opacity: 0; transform: translateY(0.45em); } }
@keyframes ag-cb-item-in-top { from { opacity: 0; transform: translateY(-0.45em); } }
.ag-cb-menu-item:hover { background: var(--ag-white-12); }
.ag-cb-menu-item:focus { outline: none; }
.ag-cb-menu-item:focus-visible { background: var(--ag-white-12); box-shadow: inset 0 0 0 1.5px var(--ag-white-60); }
.ag-cb-menu-item[aria-checked="true"] { font-weight: 600; }
.ag-cb-menu-tick { flex: none; width: 1em; text-align: center; }
/* the views button turns a little while its menu is open, like the settings gear */
.ag-cb-view svg { transition: transform 600ms var(--ag-ease-spring); }
.ag-cb-view[aria-expanded="true"] svg { transform: rotate(45deg) scale(0.9); }
/* volume: an upright glass pill with the level on top and a slider that fills and glows like the
   song's progress */
.ag-cb-volpop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ag-space-0-375em);
  padding: var(--ag-space-0-625em) var(--ag-space-0-375em) var(--ag-space-0-75em);
  border-radius: var(--ag-radius-pill);
}
.ag-cb-volpct {
  min-width: 2.6em;
  font-size: var(--ag-text-0-875em);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
  color: var(--ag-white-85);
}
.ag-cb-volrange {
  --fill: 50%;
  appearance: none;
  -webkit-appearance: none;
  writing-mode: vertical-lr;
  direction: rtl; /* bottom is silent, top is loud */
  width: 1.5em;
  height: clamp(96px, 14vmin, 200px);
  margin: 0;
  background: transparent;
  cursor: pointer;
}
.ag-cb-volrange::-webkit-slider-runnable-track {
  width: 0.375em;
  border-radius: var(--ag-radius-pill);
  background: linear-gradient(to top, var(--ag-slider-fill) var(--fill), var(--ag-slider-track) var(--fill));
  box-shadow: 0 0 0.9em color-mix(in srgb, var(--ag-cb-accent) 22%, transparent);
  transition: width 160ms ease;
}
.ag-cb-volrange:hover::-webkit-slider-runnable-track,
.ag-cb-volrange:active::-webkit-slider-runnable-track { width: 0.5em; }
.ag-cb-volrange::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 1.125em;
  height: 1.125em;
  margin-left: calc(-0.5 * (1.125em - 0.375em));
  border-radius: var(--ag-radius-circle);
  background: var(--ag-white);
  box-shadow:
    0 0 1.2vmin color-mix(in srgb, var(--ag-cb-accent) 80%, transparent),
    var(--ag-settings-switch-shadow);
  transition: transform 150ms ease, margin 160ms ease;
}
.ag-cb-volrange:hover::-webkit-slider-thumb,
.ag-cb-volrange:active::-webkit-slider-thumb { margin-left: calc(-0.5 * (1.125em - 0.5em)); }
.ag-cb-volrange:active::-webkit-slider-thumb { transform: scale(1.12); }
.ag-cb-volrange:focus { outline: none; }
.ag-cb-volrange:focus-visible::-webkit-slider-thumb { box-shadow: var(--ag-quick-focus-ring), var(--ag-settings-switch-shadow); }
/* reduced motion: a plain fade for the pop-ups, nothing moves or turns */
.ag-cb.ag-cb-reduced .ag-cb-pop { animation: ag-cb-fade-in 140ms ease-out both; }
.ag-cb.ag-cb-reduced .ag-cb-menu-item { animation: none; }
.ag-cb.ag-cb-reduced .ag-cb-view svg { transition: none; transform: none; }
.ag-cb.ag-cb-reduced .ag-cb-volrange::-webkit-slider-thumb,
.ag-cb.ag-cb-reduced .ag-cb-volrange::-webkit-slider-runnable-track { transition: none; transform: none; }
@media (prefers-reduced-motion: reduce) {
  .ag-cb-pop, .ag-cb.ag-cb-top .ag-cb-pop { animation: ag-cb-fade-in 140ms ease-out both; }
  .ag-cb-menu-item { animation: none; }
  .ag-cb-view svg { transition: none; transform: none !important; }
  .ag-cb-volrange::-webkit-slider-thumb,
  .ag-cb-volrange::-webkit-slider-runnable-track { transition: none; transform: none !important; }
}
@keyframes ag-cb-fade-in { from { opacity: 0; } }
`;

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "wheel"];

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// Format milliseconds as m:ss (clamped at 0:00); non-finite / null returns "--:--".
export function formatTime(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "--:--";
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Determine bar and button visibility from playback.controls and whether a track exists.
export function visibleButtons(controls, hasTrack) {
  if (!hasTrack || !controls || typeof controls !== "object") {
    return { bar: false, previous: false, play_pause: false, next: false, seek: false, shuffle: false, repeat: false, volume: false };
  }
  return {
    bar: true,
    previous: controls.previous === true,
    play_pause: controls.play_pause === true,
    next: controls.next === true,
    seek: controls.seek === true,
    // a player that does not report them (or reports false) gets no dead buttons
    shuffle: controls.shuffle === true,
    repeat: controls.repeat === true,
    volume: controls.volume === true,
  };
}

// Convert a normalized bar fraction [0, 1] into a seek position in milliseconds,
// or null when the track duration is unknown.
export function seekMsFromFraction(fraction, durationMs) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return Math.round(clamp01(fraction) * durationMs);
}

// Normalized progress in [0, 1] for the bar fill.
export function progressFraction(positionMs, durationMs) {
  if (typeof positionMs !== "number" || !Number.isFinite(positionMs)) return 0;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return clamp01(positionMs / durationMs);
}

// The least movement of the progress line worth a redraw: half a device pixel, in CSS pixels. The
// bar sits on blurred glass, so every change of what it covers is a redraw; a step smaller than the
// screen can show draws the same pixels again. (devicePixelRatio 2 -> 0.25 CSS px.)
export function progressStep(devicePixelRatio = 1) {
  const d = typeof devicePixelRatio === "number" && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? devicePixelRatio
    : 1;
  return 0.5 / d;
}

// Whether the progress line moved far enough to be worth writing: `last` and `next` are the thumb's
// offset in CSS pixels along the bar (NaN before the first write, after a resize or a new song,
// which always writes), `step` is progressStep().
export function progressMoved(last, next, step = progressStep()) {
  if (!Number.isFinite(last) || !Number.isFinite(next)) return true;
  return Math.abs(next - last) >= step;
}

// Play/Pause button icon key and accessible label.
export function playPauseMeta(playing) {
  return playing
    ? { icon: "pause", label: "Pause" }
    : { icon: "play", label: "Play" };
}

// Whether the bar should currently be visible on screen. `hide` is controlbar_hide: "never" keeps it
// up; "normal" follows the cursor's idle timer; "fast" and "slow" follow `awake` (the bar's own
// timer, see CONTROLBAR_HIDE_MS) instead. `holding`: a panel or pop-up is open. `focused`: the
// keyboard's focus is in the bar, which holds it up whether or not the cursor is idle. `keyboard`:
// Tab has just brought it up, before focus lands in it. `hasExtras`: the bar has a button of its own
// that works without a song (settings, the view switch): with nothing playing, or a player without
// controls, the bar still shows for those (the transport hidden).
export function isBarShown({ idle, hovering, dragging, hasControls, hasTrack, hide = "normal", awake = null, holding = false, hasExtras = false, focused = false, keyboard = false }) {
  if ((!hasControls || !hasTrack) && !hasExtras) return false;
  if (hide === "never") return true;
  const active = (hide === "fast" || hide === "slow") && awake !== null ? !!awake : !idle;
  return active || !!hovering || !!dragging || !!holding || !!focused || !!keyboard;
}

// Whether a Tab press needs the bar marked as the keyboard's reveal (which drops the visibility
// transition, so the bar is in the tab order in the very task the key goes down). `visible`: the bar
// is shown; `visibility`: its computed visibility (null when it cannot be read); `transitioning`: a
// visibility transition is still running. A bar that is not fully on screen is not reachable yet:
// woken by the pointer in the same frame, it is `visible` while the browser still computes nothing
// of it, and, picking the next focus target before the next frame, the browser steps over the bar
// and lands on whatever comes after it (the app's corner buttons).
export function needsKeyboardReveal({ visible, visibility = null, transitioning = false }) {
  if (!visible) return true;
  if (transitioning) return true;
  return visibility !== null && visibility !== "visible";
}

// Where the bar's top edge goes when it sits at the top of the screen: 4% down, or just under the
// view's own top elements (song card, header, sign) that it would otherwise cover. `rects` are the
// elements' {left, right, top, bottom}; only those across the bar's width and in the upper part of the
// screen count. The bar never goes lower than a third of the screen, unless `capped` is false (a view
// whose top element may be taller, like the Album screen's song card): then it goes just under it,
// as long as the whole bar stays on screen.
export function barTopPx(viewportH, bar, rects, gap = 8, capped = true) {
  const base = viewportH * 0.04;
  let top = base;
  for (const r of rects || []) {
    if (!r || !(r.right > bar.left) || !(r.left < bar.right) || !(r.bottom > 0) || r.top > viewportH * 0.4) continue;
    top = Math.max(top, r.bottom + gap);
  }
  const barH = bar && bar.height > 0 ? bar.height : 0;
  const max = capped ? viewportH / 3 : viewportH - barH - base;
  return Math.round(Math.min(top, Math.max(base, max)));
}

// How far a `playback` report's position is from a seek target (moved on by the time since it was
// asked for, while playing); Infinity when the report carries no position.
export function seekReportDistance(target, msg, now = Date.now()) {
  if (!target || !msg || typeof msg.position_ms !== "number" || !Number.isFinite(msg.position_ms)) return Infinity;
  const at = typeof msg.sampled_at_ms === "number" && Number.isFinite(msg.sampled_at_ms) ? Math.min(msg.sampled_at_ms, now) : now;
  return Math.abs(msg.position_ms - (target.ms + (target.playing ? Math.max(0, at - target.at) : 0)));
}

// Whether a `playback` message with reason "seek" reports the newest seek asked for: its position
// is near that target, and no nearer to an older seek not yet reported (`older`, e.g. a drag the
// keys have since replaced: its late report must not clear the newer seek, even close to it).
export function confirmsSeek(pending, msg, now = Date.now(), tolerance = 1500, older = []) {
  const d = seekReportDistance(pending, msg, now);
  if (!(d <= tolerance)) return false;
  return (older || []).every((t) => !t || d <= seekReportDistance(t, msg, now));
}

// The hotkey cycle (VIEWS in afterglow/protocol.py without "off"); tests/test_controlbar.mjs keeps it equal.
export const VIEW_CYCLE = ["kinetic", "bubbles", "constellation", "ribbon", "neon", "cascade", "lens", "aura", "glass", "notifications", "liquid", "map", "eclipse", "vinyl", "album_art"];

// The view after `current` in the cycle (the first one when `current` is not in it).
export function nextViewName(current, order = VIEW_CYCLE) {
  const i = order.indexOf(current);
  return order[(i + 1) % order.length];
}

// A view's display name, from the shared list of views (the Album view's folder is "album").
export function viewLabel(name) {
  const key = name === "album_art" ? "album" : name;
  const v = Object.hasOwn(VIEW_OPTIONS.views || {}, key) ? VIEW_OPTIONS.views[key] : null;
  return v && typeof v.label === "string" ? v.label : String(name);
}

// The monitor this view window is on: the `monitor` URL parameter (the desktop app puts the monitor's
// id on every view window's address, electron/lib/views.js). null in a plain browser tab.
export function monitorIdFromSearch(search) {
  try {
    const id = new URLSearchParams(search || "").get("monitor");
    return id && id.length <= 200 ? id : null;
  } catch {
    return null;
  }
}

// The monitor entry (from the `monitors` message) of `id`, or null.
export function monitorEntry(monitors, id) {
  const list = monitors && Array.isArray(monitors.monitors) ? monitors.monitors : [];
  return (id && list.find((m) => m && m.id === id)) || null;
}

// Shuffle button state (playback.shuffle: true / false / null) and repeat (none / list / track / null).
export function shuffleMeta(shuffle) {
  return shuffle === true ? { on: true, label: "Shuffle on" } : { on: false, label: "Shuffle off" };
}
export function repeatMeta(repeat) {
  if (repeat === "list") return { on: true, badge: "", label: "Repeat all" };
  if (repeat === "track") return { on: true, badge: "1", label: "Repeat one" };
  return { on: false, badge: "", label: "Repeat off" };
}

// Which speaker icon a volume (0..1, null = unknown) gets.
export function volumeIcon(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "volumeHigh";
  return v <= 0.001 ? "volumeMute" : v < 0.5 ? "volumeLow" : "volumeHigh";
}

// One step up (dir > 0) or down from a volume, rounded to whole steps and kept within 0..1.
export function stepVolume(v, dir, step = VOLUME_STEP) {
  const base = (typeof v === "number" && Number.isFinite(v) ? v : 0.5) / step;
  // to the next multiple of the step in that direction (0.52 up is 0.55, down is 0.5)
  const n = (dir > 0 ? Math.floor(base + 1e-6) + 1 : Math.ceil(base - 1e-6) - 1) * step;
  return clamp01(Math.round(n * 1000) / 1000);
}

// Sends volume levels at most every `intervalMs` while dragging: the first at once, then the latest
// one as the interval ends. flush() sends the final value right away (the release of the slider).
export function createVolumeSender(send, { intervalMs = VOLUME_SEND_MS, now = Date.now, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
  let last = -Infinity;
  let pending = null;
  let timer = null;
  const fire = (v) => { last = now(); pending = null; send(v); };
  return {
    push(v) {
      const wait = last + intervalMs - now();
      if (wait <= 0 && timer === null) { fire(v); return; }
      pending = v;
      if (timer === null) {
        timer = setTimer(() => { timer = null; if (pending !== null) fire(pending); }, Math.max(0, wait));
      }
    },
    flush(v = pending) {
      if (timer !== null) { clearTimer(timer); timer = null; }
      pending = null;
      if (typeof v === "number") fire(v);
    },
    cancel() {
      if (timer !== null) { clearTimer(timer); timer = null; }
      pending = null;
    },
  };
}

// Position (ms) displayed on the progress bar: drag overrides live playback,
// followed by a short pending-seek hold until the backend echoes the new position.
export function barPositionMs(liveMs, durationMs, dragFraction = null, pendingSeek = null, now = Date.now()) {
  const dur = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const clampPos = (v) => (dur ? Math.min(Math.max(v, 0), dur) : Math.max(v, 0));
  if (typeof dragFraction === "number" && Number.isFinite(dragFraction) && dur > 0) {
    return seekMsFromFraction(dragFraction, dur);
  }
  if (pendingSeek && typeof pendingSeek.ms === "number") {
    const elapsed = pendingSeek.playing ? Math.max(0, now - pendingSeek.at) : 0;
    return clampPos(pendingSeek.ms + elapsed);
  }
  const live = typeof liveMs === "number" && Number.isFinite(liveMs) ? liveMs : 0;
  return clampPos(live);
}

// What a screen reader is given for the progress control: the position, and the position and length
// as text. Both come from here, with formatTime's floor, so "1:23" is 83 in the value and in the
// text, never 84 beside 1:23. The value's scale is whole seconds for a song and a finer one for a
// clip shorter than that (0:00 long, and a maximum of 0 would say nothing): tenths, hundredths, then
// milliseconds, whichever first makes a maximum of at least 1, with the value on the same scale.
// Without a known length there is no value and no maximum (an indeterminate progress bar): a positive
// value under a maximum of 0 says nothing true.
const ARIA_UNITS_MS = [1000, 100, 10, 1];
export function sliderAriaUnit(durationMs) {
  for (const unit of ARIA_UNITS_MS) if (durationMs / unit >= 1) return unit;
  return 1;
}
export function sliderAriaValues(posMs, durationMs) {
  const pos = typeof posMs === "number" && Number.isFinite(posMs) ? Math.max(0, posMs) : 0;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    return { now: null, max: null, text: formatTime(pos) };
  }
  const unit = sliderAriaUnit(durationMs);
  const max = Math.max(1, Math.floor(durationMs / unit));
  const shown = Math.min(pos, max * unit); // never past the end: the value stays within the maximum
  return { now: Math.floor(shown / unit), max, text: `${formatTime(shown)} of ${formatTime(durationMs)}` };
}

// The roles that make a node a control of its own: a key pressed there is the control's.
const CONTROL_ROLES = /^(slider|menu|menuitem|menuitemradio|menuitemcheckbox|button|switch|dialog|textbox|spinbutton)$/;

// One node of a key event's path: a field, a button, a control's role, or the app's own chrome (the
// host of the corner buttons' closed shadow root: all a key event from their buttons shows the page).
function isControlNode(node) {
  if (!node || typeof node !== "object") return false;
  const tag = String(node.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return true;
  if (node.isContentEditable) return true;
  if (typeof node.getAttribute !== "function") return false;
  const role = node.getAttribute("role");
  if (role && CONTROL_ROLES.test(role)) return true;
  return node.getAttribute("data-afterglow-chrome") !== null;
}

// The nodes a key event went through, the target first; through shadow roots too. Without an event's
// path (a hand-made one), the target's ancestors are walked instead.
function eventPath(targetOrEvent) {
  const target = targetOrEvent.target && typeof targetOrEvent.target === "object" ? targetOrEvent.target : targetOrEvent;
  if (typeof targetOrEvent.composedPath === "function") {
    let path = null;
    try { path = targetOrEvent.composedPath(); } catch { path = null; }
    if (Array.isArray(path) && path.length) return path;
  }
  const nodes = [];
  for (let n = target; n; n = n.parentNode) nodes.push(n);
  return nodes;
}

// A key pressed on a control (a field, slider, button, menu, or inside the player bar, its pop-ups, a
// settings panel or the app's corner buttons) belongs to that control, not to the view's own
// shortcuts. Takes the event or its target: an event's composed path counts, so a button in a shadow
// root still does (its key events come out retargeted to the host, but the path names the button).
export function isEditableOrControlTarget(targetOrEvent) {
  if (!targetOrEvent || typeof targetOrEvent !== "object") return false;
  const path = eventPath(targetOrEvent);
  for (const node of path) if (isControlNode(node)) return true;
  const target = path[0];
  if (target && typeof target.closest === "function" && target.closest(".ag-cb, .ag-cb-pop, .ag-qp")) return true;
  return false;
}

function setButtonIcon(doc, btn, icon) {
  if (!icon) return;
  if (typeof icon === "object" && icon.nodeType) {
    btn.textContent = "";
    btn.appendChild(icon);
    return;
  }
  const raw = String(icon).trim();
  if (raw.startsWith("<svg")) {
    btn.innerHTML = raw;
  } else if (raw.startsWith("<")) {
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${raw}</svg>`;
  } else {
    btn.textContent = raw;
  }
}

function injectStyle(doc) {
  if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
  loadUITokens(doc);
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(style);
}


const domEl = (doc, tag, cls, attrs = {}) => {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else node.setAttribute(k, v);
  }
  return node;
};

const within = (node, ancestor) => {
  for (let n = node; n; n = n.parentNode) if (n === ancestor) return true;
  return false;
};

// Keep a pop-up (centred over its button) inside the window.
function keepPopOnScreen(win, pop) {
  pop.style.transform = "";
  const r = pop.getBoundingClientRect();
  const vw = win.innerWidth;
  if (typeof vw !== "number" || typeof r.right !== "number" || !r.width) return;
  const edge = 8;
  const shift = r.left < edge ? edge - r.left : r.right > vw - edge ? vw - edge - r.right : 0;
  if (shift) pop.style.transform = `translateX(calc(-50% + ${Math.round(shift)}px))`;
}

// The view button (the player bar's, and usable on its own): a click goes to the next view (the
// monitor's `view` through ag.setSettings), a right-click, long press or Up/Down lists them all.
// `button` sits inside a wrapper (options.wrap, or its parent) that is hidden while this window has no
// monitor entry; the pop-up menu is added to that wrapper. Options: monitorId, icon (true: the bar's
// icon), onOpen (the menu is about to open), onChange (it opened or closed), document, window, setTimeout,
// clearTimeout. Returns { wrap, menu, open, close(restoreFocus), isOpen, render, destroy }.
export function mountViewSwitch(ag, button, options = {}) {
  const doc = options.document || button?.ownerDocument || globalThis.document;
  const win = options.window || doc?.defaultView || globalThis.window;
  if (!doc || !win || !button) {
    return { wrap: null, menu: null, open() {}, close() {}, isOpen: () => false, render() {}, destroy() {} };
  }
  injectStyle(doc);
  const setT = options.setTimeout || (win.setTimeout ? win.setTimeout.bind(win) : globalThis.setTimeout);
  const clearT = options.clearTimeout || (win.clearTimeout ? win.clearTimeout.bind(win) : globalThis.clearTimeout);
  const monitorId = options.monitorId !== undefined ? options.monitorId : monitorIdFromSearch(win.location?.search || "");
  const wrap = options.wrap || button.parentNode;
  const menu = options.menu || domEl(doc, "div", "ag-cb-pop ag-cb-menu", { role: "menu", "aria-label": "Looks" });
  if (!menu.parentNode) wrap.appendChild(menu);
  menu.hidden = true;
  wrap.hidden = true;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  if (options.icon) button.innerHTML = ICONS.views;

  let isOpen = false;
  let menuItems = [];
  let popTimer = null;
  let pointerInPop = false;
  let pressTimer = null;
  let longFired = false;
  let lastTitle = "";

  const currentView = () => {
    const entry = monitorEntry(ag.monitors, monitorId);
    return entry ? entry.view : null;
  };
  function setView(name) {
    if (!monitorId || !VIEW_CYCLE.includes(name) || name === currentView()) return false;
    return ag.setSettings({ monitors: { [monitorId]: { view: name } } });
  }
  function holdAwake(hold) {
    try {
      const Ev = win.CustomEvent || globalThis.CustomEvent;
      win.dispatchEvent(new Ev("afterglow:hold-awake", { detail: { hold } }));
    } catch { /* ignore */ }
  }
  function armIdle() {
    if (popTimer !== null) clearT(popTimer);
    popTimer = setT(() => {
      popTimer = null;
      if (!isOpen) return;
      if (pointerInPop || within(doc.activeElement, wrap)) { armIdle(); return; }
      close(false);
    }, POP_IDLE_MS);
  }
  function buildMenu() {
    menuItems = [];
    menu.textContent = "";
    const cur = currentView();
    for (const name of VIEW_CYCLE) {
      const on = name === cur;
      const item = domEl(doc, "button", "ag-cb-menu-item", { type: "button", role: "menuitemradio", "aria-checked": String(on), "data-view": name });
      item.style.setProperty("--k", String(menuItems.length));
      item.append(domEl(doc, "span", "ag-cb-menu-tick", { "aria-hidden": "true", text: on ? "\u2713" : "" }), domEl(doc, "span", "", { text: viewLabel(name) }));
      item.addEventListener("click", () => {
        close(true);
        setView(name);
      });
      menu.appendChild(item);
      menuItems.push(item);
    }
  }
  function onOutside(e) {
    if (within(e.target, wrap)) return;
    close(false);
  }
  function onPopKey(e) {
    if (!isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (e.key === "Tab") { close(false); return; }
    if (!menuItems.length) return;
    const i = menuItems.indexOf(e.target);
    let to = -1;
    if (e.key === "ArrowDown") to = (i + 1) % menuItems.length;
    else if (e.key === "ArrowUp") to = (i <= 0 ? menuItems.length : i) - 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = menuItems.length - 1;
    if (to < 0) return;
    e.preventDefault();
    if (menuItems[to].focus) menuItems[to].focus({ preventScroll: true });
  }
  function close(restoreFocus = false) {
    if (!isOpen) return;
    isOpen = false;
    menu.hidden = true;
    delete menu.dataset.afterglowEsc; // electron/viewpreload.js: Esc closes this, not full screen
    button.setAttribute("aria-expanded", "false");
    if (popTimer !== null) { clearT(popTimer); popTimer = null; }
    pointerInPop = false;
    win.removeEventListener("pointerdown", onOutside, true);
    win.removeEventListener("keydown", onPopKey, true);
    menu.textContent = "";
    menuItems = [];
    holdAwake(false);
    if (options.onChange) options.onChange(false);
    if (restoreFocus && button.focus) button.focus({ preventScroll: true });
  }
  function open() {
    if (isOpen) return;
    if (options.onOpen) options.onOpen();
    isOpen = true;
    buildMenu();
    menu.hidden = false;
    menu.dataset.afterglowEsc = "open";
    button.setAttribute("aria-expanded", "true");
    keepPopOnScreen(win, menu);
    holdAwake(true);
    if (options.onChange) options.onChange(true);
    win.addEventListener("pointerdown", onOutside, true);
    win.addEventListener("keydown", onPopKey, true);
    armIdle();
    const item = menuItems[Math.max(0, VIEW_CYCLE.indexOf(currentView()))];
    if (item && item.focus) item.focus({ preventScroll: true });
  }

  function render() {
    const entry = typeof ag.setSettings === "function" ? monitorEntry(ag.monitors, monitorId) : null;
    wrap.hidden = !entry;
    if (!entry) {
      if (isOpen) close(false);
      return;
    }
    const label = viewLabel(nextViewName(entry.view));
    const title = `Next look: ${label} (right-click for all looks)`;
    if (title === lastTitle) return;
    lastTitle = title;
    button.title = title;
    button.setAttribute("aria-label", `Next look: ${label}`);
  }

  function cancelPress() {
    if (pressTimer === null) return;
    clearT(pressTimer);
    pressTimer = null;
  }
  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    longFired = false;
    cancelPress();
    pressTimer = setT(() => {
      pressTimer = null;
      longFired = true;
      open();
    }, LONG_PRESS_MS);
  }
  function onClick(e) {
    if (longFired) { longFired = false; return; }
    if (isOpen) { close(true); return; }
    setView(nextViewName(currentView()));
    if (e.detail > 0 && button.blur) button.blur();
  }
  function onContext(e) {
    e.preventDefault();
    cancelPress();
    if (isOpen) close(true);
    else open();
  }
  function onKey(e) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    open();
  }
  const onEnter = () => { pointerInPop = true; };
  const onLeave = () => { pointerInPop = false; if (isOpen) armIdle(); };

  button.addEventListener("click", onClick);
  button.addEventListener("pointerdown", onPointerDown);
  button.addEventListener("pointerup", cancelPress);
  button.addEventListener("pointerleave", cancelPress);
  button.addEventListener("pointercancel", cancelPress);
  button.addEventListener("contextmenu", onContext);
  button.addEventListener("keydown", onKey);
  wrap.addEventListener("mouseenter", onEnter);
  wrap.addEventListener("mouseleave", onLeave);
  const unsub = ag.on("monitors", render);
  render();

  return {
    wrap,
    menu,
    open,
    close,
    isOpen: () => isOpen,
    render,
    destroy() {
      close(false);
      cancelPress();
      if (typeof unsub === "function") { try { unsub(); } catch { /* ignore */ } }
      button.removeEventListener("click", onClick);
      button.removeEventListener("pointerdown", onPointerDown);
      button.removeEventListener("pointerup", cancelPress);
      button.removeEventListener("pointerleave", cancelPress);
      button.removeEventListener("pointercancel", cancelPress);
      button.removeEventListener("contextmenu", onContext);
      button.removeEventListener("keydown", onKey);
      wrap.removeEventListener("mouseenter", onEnter);
      wrap.removeEventListener("mouseleave", onLeave);
    },
  };
}

// Mount the hover player control bar onto a lyric view.
export function mountControlBar(ag, options = {}) {
  const doc = options.document || options.target?.ownerDocument || globalThis.document;
  const win = options.window || doc?.defaultView || globalThis.window;
  const host = options.target || doc?.body || doc?.documentElement;
  if (!doc || !win || !host) {
    return { addButton: () => null, seek: () => false, positionMs: () => 0, refresh: () => {}, destroy: () => {} };
  }

  injectStyle(doc);

  const el = (tag, cls, attrs = {}) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else node.setAttribute(k, v);
    }
    return node;
  };

  const root = el("div", "ag-cb", { role: "region", "aria-label": "Playback controls", "aria-hidden": "true" });
  const btnGroup = el("div", "ag-cb-buttons");
  const prevBtn = el("button", "ag-cb-btn ag-cb-prev", { type: "button", title: "Previous", "aria-label": "Previous", "data-act": "previous", html: ICONS.previous });
  const playBtn = el("button", "ag-cb-btn ag-cb-play", { type: "button", title: "Play", "aria-label": "Play", "data-act": "play_pause", html: ICONS.play });
  const nextBtn = el("button", "ag-cb-btn ag-cb-next", { type: "button", title: "Next", "aria-label": "Next", "data-act": "next", html: ICONS.next });
  const shuffleBtn = el("button", "ag-cb-btn ag-cb-mode ag-cb-shuffle", { type: "button", title: "Shuffle off", "aria-label": "Shuffle", "aria-pressed": "false", "data-act": "shuffle", html: ICONS.shuffle });
  const repeatBtn = el("button", "ag-cb-btn ag-cb-mode ag-cb-repeat", { type: "button", title: "Repeat off", "aria-label": "Repeat", "aria-pressed": "false", "data-act": "repeat", html: ICONS.repeat });
  const repeatBadge = el("span", "ag-cb-badge", { text: "1", "aria-hidden": "true" });
  repeatBadge.hidden = true;
  repeatBtn.appendChild(repeatBadge);
  shuffleBtn.hidden = true;
  repeatBtn.hidden = true;
  btnGroup.append(shuffleBtn, prevBtn, playBtn, nextBtn, repeatBtn);

  const progressWrap = el("div", "ag-cb-progress");
  const elapsedEl = el("span", "ag-cb-time ag-cb-elapsed", { text: "0:00" });
  const hitEl = el("div", "ag-cb-hit", { role: "progressbar", "aria-label": "Playback progress", "aria-valuemin": "0" });
  const trackEl = el("div", "ag-cb-track");
  const fillEl = el("div", "ag-cb-fill");
  const thumbEl = el("div", "ag-cb-thumb");
  trackEl.appendChild(fillEl);
  hitEl.append(trackEl, thumbEl);
  const totalEl = el("span", "ag-cb-time ag-cb-total", { text: "--:--" });
  progressWrap.append(elapsedEl, hitEl, totalEl);

  const sepEl = el("div", "ag-cb-sep");
  sepEl.hidden = true;
  const extrasEl = el("div", "ag-cb-extras");
  extrasEl.hidden = true;

  // volume: a speaker button with a small slider over it (only when the player lets other apps set it)
  const volWrap = el("div", "ag-cb-wrap");
  const volBtn = el("button", "ag-cb-btn ag-cb-extra ag-cb-vol", { type: "button", title: "Volume", "aria-label": "Volume", "aria-haspopup": "true", "aria-expanded": "false", "data-cb-id": "volume", html: ICONS.volumeHigh });
  const volPop = el("div", "ag-cb-pop ag-cb-volpop", { role: "group", "aria-label": "Volume" });
  const volInput = el("input", "ag-cb-volrange", { type: "range", min: "0", max: "100", step: "1", "aria-label": "Volume" });
  const volPct = el("span", "ag-cb-volpct", { "aria-hidden": "true" });
  volPop.append(volPct, volInput);
  volWrap.append(volBtn, volPop);
  volWrap.hidden = true;
  volPop.hidden = true;
  // switch view: a click goes to the next view, a right-click or long press lists them all
  const viewWrap = el("div", "ag-cb-wrap");
  const viewBtn = el("button", "ag-cb-btn ag-cb-extra ag-cb-view", { type: "button", title: "Next look", "aria-label": "Next look", "aria-haspopup": "menu", "aria-expanded": "false", "data-cb-id": "view", html: ICONS.views });
  viewWrap.append(viewBtn);
  viewWrap.hidden = true;
  extrasEl.append(volWrap, viewWrap);

  root.append(btnGroup, progressWrap, sepEl, extrasEl);
  host.appendChild(root);

  const mq = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const searchStr = win.location?.search || "";
  let motionParam = false;
  try { motionParam = new URLSearchParams(searchStr).get("motion") === "reduced"; } catch { /* ignore */ }

  let cursorIdle = Boolean(doc.documentElement?.classList?.contains("cursor-idle"));
  let hovering = false;
  let visible = false;
  // The keyboard's way in: the bar hides with the cursor, and `visibility: hidden` keeps Tab out of
  // it, so a Tab press brings it up (before the browser picks the next focus target); a focus that
  // lands in the bar shows it too, and holds it up while it is there.
  let focusWithin = false;
  let tabRevealed = false;
  let rafId = 0;
  let barW = 0;
  let trackId = ag.track ? ag.track.id : null;

  const setT = options.setTimeout || (win.setTimeout ? win.setTimeout.bind(win) : globalThis.setTimeout);
  const clearT = options.clearTimeout || (win.clearTimeout ? win.clearTimeout.bind(win) : globalThis.clearTimeout);
  // The bar's options (controlbar_hide / _position / _size) and its own hide timer for "fast" and "slow"
  // ("normal" follows the cursor's idle timer, "never" keeps the bar up).
  let prefs = { hide: "normal", position: "bottom", size: "normal" };
  let awake = !cursorIdle;
  let awakeTimer = null;
  let lastWake = 0;
  let holds = 0;
  // The monitor this window is on (the desktop app puts it in the address); no monitor, no view button.
  const avoidTop = Array.isArray(options.avoidTop) ? options.avoidTop : []; // selectors of the view's top elements
  const monitorId = options.monitorId !== undefined ? options.monitorId : monitorIdFromSearch(searchStr);
  const viewSwitch = mountViewSwitch(ag, viewBtn, {
    document: doc, window: win, monitorId, setTimeout: setT, clearTimeout: clearT,
    onOpen: () => closePop(false), onChange: () => syncVisibility(),
  });
  let openPop = null; // "volume" | null (the view menu is mountViewSwitch's; the two never show together)
  let popTimer = null;
  let pointerInPop = false;
  let volume = null;
  let volDragging = false;
  let volBusyUntil = 0;
  let lastVolPct = -1;
  let lastVolIcon = "";
  const sender = createVolumeSender((v) => ag.control("volume", v), { setTimer: setT, clearTimer: clearT });

  // Seek drag state: bound to the track id on which pointerdown occurred.
  const drag = { active: false, pointerId: -1, frac: 0, trackId: null };
  let pendingSeek = null;
  // seeks asked for before the pending one and not reported yet (their reports come in late)
  let olderSeeks = [];
  // a one-shot redraw when the pending seek runs out (paused, no frame loop to notice)
  let expiryTimer = null;

  // Cached last rendered values so steady paused states do zero DOM writes.
  let lastAccent = "";
  let lastPlaying = null;
  let lastElapsed = "";
  let lastTotal = "";
  let lastFill = "";
  let lastThumb = "";
  let lastFillX = NaN;   // the thumb offset drawn last, in CSS pixels (NaN: draw the next one)
  let lastShuffle = "";
  let lastRepeat = "";

  const rAF = win.requestAnimationFrame?.bind(win) || globalThis.requestAnimationFrame;
  const cAF = win.cancelAnimationFrame?.bind(win) || globalThis.cancelAnimationFrame;
  // The bar's own frame gate: the page's cap (30 fps at Balanced, shared/framecap.js), so the
  // blurred glass is not redrawn for a line that moved a fraction of a pixel.
  const gate = frameGate();
  const deviceDpr = () => (typeof win.devicePixelRatio === "number" && win.devicePixelRatio > 0 ? win.devicePixelRatio : 1);

  const currentControls = () => (ag.playback && typeof ag.playback.controls === "object" ? ag.playback.controls : null);
  const flagsNow = () => visibleButtons(currentControls(), !!ag.track);
  const canSeekNow = () => {
    const f = flagsNow();
    return f.seek && !!(ag.track && typeof ag.track.duration_ms === "number" && ag.track.duration_ms > 0);
  };
  // a seek to a given time (keys, lyric lines) needs no duration, only the player's support
  const canSeekTo = () => flagsNow().seek && !!ag.track;

  function measureBar() {
    barW = trackEl.clientWidth || 0;
    lastThumb = "";
    lastFillX = NaN;   // a new width: the thumb goes to its new offset, however small the step
  }
  // a new track width: the thumb moves to its new pixel offset now (paused, no loop would)
  function remeasure() {
    measureBar();
    if (visible && !progressWrap.hidden && !rafId) renderProgress(Date.now());
  }

  let resizeObs = null;
  const RO = win.ResizeObserver || globalThis.ResizeObserver;
  if (typeof RO === "function") {
    resizeObs = new RO((entries) => {
      remeasure();
      if (entries && entries.some((en) => en.target === root)) measureSpace();
    });
    resizeObs.observe(trackEl);
    resizeObs.observe(root);
  }

  function syncReduced() {
    const red = motionParam || !!(ag.settings && ag.settings.reduced_motion === true) || !!(mq && mq.matches);
    root.classList.toggle("ag-cb-reduced", red);
  }

  function syncAccent() {
    const color = accentFor(ag.track, ag.settings).color || "#ffffff";
    if (color === lastAccent) return;
    lastAccent = color;
    root.style.setProperty("--ag-cb-accent", color);
  }

  function cancelDrag() {
    if (!drag.active) return;
    drag.active = false;
    drag.pointerId = -1;
    drag.trackId = null;
    progressWrap.classList.remove("ag-cb-dragging");
  }

  // the song position itself, not livePositionMs() (that one runs ahead for lyric timing)
  const liveNow = () => (typeof ag.positionMs === "function" ? ag.positionMs() : typeof ag.livePositionMs === "function" ? ag.livePositionMs() : 0);
  function clearPending() {
    pendingSeek = null;
    olderSeeks = [];
    if (expiryTimer !== null) { clearT(expiryTimer); expiryTimer = null; }
  }
  // a requested seek holds until the player reports it (or a while passes)
  function settlePending(now) {
    if (!pendingSeek) return;
    const age = now - pendingSeek.at;
    if ((Math.abs(liveNow() - pendingSeek.ms) < PENDING_SEEK_MATCH_MS && age > PENDING_SEEK_SETTLE_MS) || age > PENDING_SEEK_MS) {
      clearPending();
    }
  }
  // The one-shot redraw at the end of the hold, for a paused bar that draws no frames of its own.
  // It is armed from `pendingSeek.at`, so it must be armed again whenever the hold starts counting
  // from a new moment (a seek, a pause that freezes it, a resume that lets it count on): an old
  // timer left running would fire while the restarted hold is still young, see nothing to settle,
  // and never come back, leaving the bar on an unconfirmed position for good.
  function armExpiry(now) {
    if (expiryTimer !== null) { clearT(expiryTimer); expiryTimer = null; }
    if (!pendingSeek) return;
    expiryTimer = setT(() => {
      expiryTimer = null;
      const at = Date.now();
      settlePending(at);
      if (visible && !progressWrap.hidden) renderProgress(at);
    }, Math.max(0, pendingSeek.at + PENDING_SEEK_MS + 50 - now));
  }
  // A pause freezes the position the bar shows where the pause found it (AG64): a seek still waiting
  // for the player's report stops counting on, instead of running ahead of a song that stopped.
  function freezePending(now) {
    if (!pendingSeek || !pendingSeek.playing) return;
    pendingSeek = { ms: barPositionMs(liveNow(), trackDur(), null, pendingSeek, now), at: now, playing: false };
    armExpiry(now);
    if (visible && !progressWrap.hidden) renderProgress(now);
  }
  // A resume lets a held seek count on again from where the pause froze it, so the bar does not stay
  // stuck behind a song that is moving (its own hold carries on from there, and ends as it should).
  function thawPending(now) {
    if (!pendingSeek || pendingSeek.playing) return;
    pendingSeek = { ms: pendingSeek.ms, at: now, playing: true };
    armExpiry(now);
  }
  // a seek report: the newest seek's clears it; an older seek's only takes that one off the list
  function onSeekReport(msg) {
    if (!pendingSeek) return;
    const now = Date.now();
    if (confirmsSeek(pendingSeek, msg, now, PENDING_SEEK_MATCH_MS, olderSeeks)) {
      clearPending();
      return;
    }
    let best = -1, bestD = Infinity;
    olderSeeks.forEach((t, i) => {
      const d = seekReportDistance(t, msg, now);
      if (d <= PENDING_SEEK_MATCH_MS && d < bestD) { best = i; bestD = d; }
    });
    if (best >= 0) olderSeeks.splice(best, 1);
  }
  const trackDur = () => (ag.track && typeof ag.track.duration_ms === "number" && ag.track.duration_ms > 0 ? ag.track.duration_ms : 0);
  // Seek and hold the new position: the bar's drag, and the view's own seeks (keys, lyric lines)
  // through the returned api, so the two never count from different places.
  function requestSeek(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return false;
    const dur = trackDur();
    const to = Math.round(dur ? Math.min(Math.max(ms, 0), dur) : Math.max(ms, 0));
    if (!ag.control("seek", to)) return false;
    if (pendingSeek) olderSeeks = [...olderSeeks, pendingSeek].slice(-8);
    pendingSeek = { ms: to, at: Date.now(), playing: !!(ag.playback && ag.playback.playing) };
    armExpiry(pendingSeek.at);
    if (visible) renderProgress(Date.now());
    return true;
  }

  // The position the bar shows: a drag in progress, else a seek just asked for (moving on while
  // playing), else the live one. The seek slider's keys count on from it, as the view's keys do.
  function shownPositionMs(now = Date.now()) {
    if (drag.active) return seekMsFromFraction(drag.frac, trackDur()) ?? liveNow();
    settlePending(now);
    return barPositionMs(liveNow(), trackDur(), null, pendingSeek, now);
  }

  // The seek slider's values, as a screen reader announces them: seconds on the player's scale, and
  // the times exactly as the bar writes them ("1:23 of 3:45"). One place decides both (sliderAriaValues),
  // so they always agree, and an unknown length is shown as the indeterminate progress bar it is.
  // Cheap enough for every frame: it writes only when a value really changed.
  let lastAriaNow = null;
  let lastAriaMax = null;
  let lastAriaText = "";
  function syncSliderAria(pos, dur) {
    const v = sliderAriaValues(pos, dur);
    if (v.max !== lastAriaMax) {
      lastAriaMax = v.max;
      if (v.max === null) hitEl.removeAttribute("aria-valuemax");
      else hitEl.setAttribute("aria-valuemax", String(v.max));
    }
    if (v.now !== lastAriaNow) {
      lastAriaNow = v.now;
      if (v.now === null) hitEl.removeAttribute("aria-valuenow");
      else hitEl.setAttribute("aria-valuenow", String(v.now));
    }
    if (v.text !== lastAriaText) {
      lastAriaText = v.text;
      hitEl.setAttribute("aria-valuetext", v.text);
    }
  }

  // `exact`: write the fill and thumb even for a move smaller than half a device pixel (a seek, a
  // pause, a resize, a drag). The frame loop leaves those out: the same pixels would be redrawn.
  function renderProgress(now = Date.now(), exact = true) {
    const dur = trackDur();
    const liveMs = liveNow();
    if (!drag.active) settlePending(now);
    const pos = barPositionMs(liveMs, dur, drag.active ? drag.frac : null, pendingSeek, now);
    const elStr = formatTime(pos);
    if (elStr !== lastElapsed) {
      lastElapsed = elStr;
      elapsedEl.textContent = elStr;
    }
    const totStr = dur ? formatTime(dur) : "--:--";
    if (totStr !== lastTotal) {
      lastTotal = totStr;
      totalEl.textContent = totStr;
    }
    syncSliderAria(pos, dur);
    const f = drag.active ? clamp01(drag.frac) : progressFraction(pos, dur);
    if (!barW && !resizeObs) measureBar();
    const x = f * barW;
    if (!exact && !progressMoved(lastFillX, x, progressStep(deviceDpr()))) return;
    lastFillX = x;
    const fStr = `scaleX(${f.toFixed(4)})`;
    if (fStr !== lastFill) {
      lastFill = fStr;
      fillEl.style.transform = fStr;
    }
    const tStr = `translate3d(${x.toFixed(1)}px,0,0)`;
    if (tStr !== lastThumb) {
      lastThumb = tStr;
      thumbEl.style.transform = tStr;
    }
  }

  function stopLoop() {
    if (!rafId) return;
    cAF(rafId);
    rafId = 0;
  }

  // Every frame only while the progress shows and moves: the bar up, a song, and playing or a drag.
  // Paused, or the bar up for its settings and view buttons alone, it is drawn once and left.
  const loopWanted = () => doc.visibilityState !== "hidden" && visible && !progressWrap.hidden &&
    (drag.active || !!(ag.playback && ag.playback.playing));
  function tick(now) {
    if (!loopWanted()) {
      rafId = 0;
      return;
    }
    // A drag follows the pointer on every frame; otherwise the page's cap (30 fps at Balanced)
    // paces the redraw, and the fill and thumb move only once they are half a device pixel on.
    const due = gate(typeof now === "number" ? now : Date.now());
    if (due || drag.active) renderProgress(Date.now(), drag.active);
    rafId = rAF(tick);
  }

  function startLoop() {
    if (!visible || doc.visibilityState === "hidden") return;
    if (!barW) measureBar();
    if (!progressWrap.hidden) renderProgress(Date.now());
    if (rafId || !loopWanted()) return;
    if (typeof rAF === "function") rafId = rAF(tick);
  }

  function onVisibility() {
    if (doc.visibilityState === "hidden") stopLoop();
    else startLoop();
  }

  const hasExtrasNow = () => !!extrasEl.children && Array.from(extrasEl.children).some((c) => !c.hidden);
  function syncVisibility() {
    const f = flagsNow();
    const extras = hasExtrasNow();
    if (!f.bar && !extras) hovering = false;
    const show = isBarShown({
      idle: cursorIdle,
      hovering,
      dragging: drag.active,
      hasControls: !!currentControls(),
      hasTrack: !!ag.track,
      hide: prefs.hide,
      awake,
      holding: holds > 0 || openPop !== null || viewSwitch.isOpen(),
      hasExtras: extras,
      focused: focusWithin,
      keyboard: tabRevealed,
    });
    // Set before the visibility below, in the same style recalculation: the browser picks the next
    // focus target in the same task as the key, so the bar must be reachable then (the class drops
    // the visibility transition, see the stylesheet).
    root.classList.toggle("ag-cb-keyboard", tabRevealed);
    if (show === visible) return;
    visible = show;
    root.classList.toggle("ag-cb-visible", show);
    if (show) {
      placeTop();
      root.removeAttribute("aria-hidden");
      startLoop();
    } else {
      root.setAttribute("aria-hidden", "true");
      stopLoop();
    }
  }

  function renderControls() {
    const f = flagsNow();
    prevBtn.hidden = !f.previous;
    playBtn.hidden = !f.play_pause;
    nextBtn.hidden = !f.next;
    shuffleBtn.hidden = !f.shuffle;
    repeatBtn.hidden = !f.repeat;
    btnGroup.hidden = !f.previous && !f.play_pause && !f.next && !f.shuffle && !f.repeat;
    progressWrap.hidden = !f.bar;

    const playing = !!(ag.playback && ag.playback.playing);
    if (playing !== lastPlaying) {
      const was = lastPlaying;
      lastPlaying = playing;
      const meta = playPauseMeta(playing);
      playBtn.innerHTML = ICONS[meta.icon];
      playBtn.title = meta.label;
      playBtn.setAttribute("aria-label", meta.label);
      // the song stopped: the position the bar shows stops with it, held seek or not; and when it
      // starts again, a held seek moves with it again
      if (was && !playing) freezePending(Date.now());
      else if (!was && playing) thawPending(Date.now());
    }

    if (f.shuffle) {
      const m = shuffleMeta(ag.playback && ag.playback.shuffle);
      if (m.label !== lastShuffle) {
        lastShuffle = m.label;
        shuffleBtn.classList.toggle("ag-cb-on", m.on);
        shuffleBtn.setAttribute("aria-pressed", String(m.on));
        shuffleBtn.title = m.label;
      }
    }
    if (f.repeat) {
      const m = repeatMeta(ag.playback && ag.playback.repeat);
      if (m.label !== lastRepeat) {
        lastRepeat = m.label;
        repeatBtn.classList.toggle("ag-cb-on", m.on);
        repeatBtn.setAttribute("aria-pressed", String(m.on));
        repeatBtn.title = m.label;
        repeatBadge.hidden = !m.badge;
        repeatBadge.textContent = m.badge || "1";
      }
    }
    renderVolume(f.volume);
    viewSwitch.render();

    const seekable = canSeekNow();
    progressWrap.classList.toggle("ag-cb-seekable", seekable);
    // a seek slider is a control of its own: focusable, with the position and length announced.
    // A player that cannot seek leaves a progress bar, which takes no focus and no keys.
    hitEl.setAttribute("role", seekable ? "slider" : "progressbar");
    if (seekable) hitEl.setAttribute("tabindex", "0");
    else hitEl.removeAttribute("tabindex");
    if (!seekable && drag.active) cancelDrag();
    syncExtras();
    syncVisibility();
    if (visible) startLoop();
  }

  function syncExtras() {
    const hasExtra = hasExtrasNow();
    sepEl.hidden = !hasExtra || progressWrap.hidden;
    extrasEl.hidden = !hasExtra;
    measureSpace();
  }

  // ---- the room the bar takes (4) ----
  // On <html>: --ag-cb-h (its height) and --ag-cb-space-bottom / --ag-cb-space-top (from that edge
  // of the window to just past the bar, 0px on the other edge), so a view can keep its content
  // clear of the bar. Measured whether or not the bar shows, so nothing moves when it appears.
  const docStyle = doc.documentElement && doc.documentElement.style;
  let lastSpace = "";
  function measureSpace() {
    if (!docStyle || typeof root.getBoundingClientRect !== "function") return;
    const r = root.getBoundingClientRect();
    const h = r && r.height ? r.height : 0;
    const vh = win.innerHeight || 0;
    const gap = Math.max(6, Math.round(Math.min(win.innerWidth || 0, vh) * 0.012));
    let top = 0, bottom = 0;
    if (h) {
      if (prefs.position === "top") top = Math.round((parseFloat(lastTop) || vh * 0.04) + h + gap);
      else bottom = Math.round(vh * 0.04 + h + gap);
    }
    const key = `${Math.round(h)}|${top}|${bottom}`;
    if (key === lastSpace) return;
    lastSpace = key;
    docStyle.setProperty("--ag-cb-h", `${Math.round(h)}px`);
    docStyle.setProperty("--ag-cb-space-top", `${top}px`);
    docStyle.setProperty("--ag-cb-space-bottom", `${bottom}px`);
  }

  // ---- the bar's options ----
  const hideDelay = () => CONTROLBAR_HIDE_MS[prefs.hide] ?? null; // null: "normal" or "never"
  function clearAwake() {
    if (awakeTimer === null) return;
    clearT(awakeTimer);
    awakeTimer = null;
  }
  // Activity (or a panel closing): "fast" and "slow" keep the bar up for their own delay.
  function wake(force = false) {
    const delay = hideDelay();
    if (delay === null) return;
    const now = Date.now();
    if (!force && awake && now - lastWake < WAKE_THROTTLE_MS) return;
    lastWake = now;
    awake = true;
    clearAwake();
    awakeTimer = setT(() => {
      awakeTimer = null;
      awake = false;
      syncVisibility();
    }, delay);
    syncVisibility();
  }
  // At the top of the screen the bar sits under the view's own top elements instead of over them.
  let lastTop = "";
  function placeTop() {
    let value = "";
    if (prefs.position === "top" && avoidTop.length && typeof doc.querySelectorAll === "function") {
      const rects = [];
      for (const sel of avoidTop) {
        for (const e of doc.querySelectorAll(sel)) {
          const r = e.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const cs = typeof win.getComputedStyle === "function" ? win.getComputedStyle(e) : null;
          if (cs && (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05)) continue;
          rects.push(r);
        }
      }
      const b = root.getBoundingClientRect();
      const gap = Math.max(6, Math.round(Math.min(win.innerWidth, win.innerHeight) * 0.012));
      value = `${barTopPx(win.innerHeight, b, rects, gap, options.avoidTopCap !== false)}px`;
    }
    if (value === lastTop) return;
    lastTop = value;
    if (value) root.style.setProperty("--ag-cb-top", value);
    else root.style.removeProperty("--ag-cb-top");
    measureSpace();
  }
  function syncPrefs() {
    const next = controlBarPrefs(ag.settings);
    const hideChanged = next.hide !== prefs.hide;
    prefs = next;
    root.classList.toggle("ag-cb-top", prefs.position === "top");
    root.classList.toggle("ag-cb-compact", prefs.size === "compact");
    placeTop();
    measureSpace();
    if (hideChanged) {
      clearAwake();
      if (hideDelay() !== null) wake(true);
      else awake = !cursorIdle;
    }
    syncVisibility();
  }

  // ---- pop-up: the volume slider (the view menu is mountViewSwitch's) ----
  const POP = { volume: [volWrap, volBtn, volPop] };

  function holdAwake(hold) {
    try {
      const Ev = win.CustomEvent || globalThis.CustomEvent;
      win.dispatchEvent(new Ev("afterglow:hold-awake", { detail: { hold } }));
    } catch { /* ignore */ }
  }

  function armPopIdle() {
    if (popTimer !== null) clearT(popTimer);
    popTimer = setT(() => {
      popTimer = null;
      if (openPop === null) return;
      const [wrap] = POP[openPop];
      if (pointerInPop || within(doc.activeElement, wrap)) { armPopIdle(); return; }
      closePop(false);
    }, POP_IDLE_MS);
  }

  function onPopOutside(e) {
    if (openPop !== null && within(e.target, POP[openPop][0])) return;
    closePop(false);
  }
  function onPopKey(e) {
    if (openPop === null) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePop(true);
      return;
    }
    if (e.key === "Tab") closePop(false);
  }

  function closePop(restoreFocus = false) {
    if (openPop === null) return;
    const [, btn, pop] = POP[openPop];
    openPop = null;
    pop.hidden = true;
    delete pop.dataset.afterglowEsc; // electron/viewpreload.js: Esc closes this, not full screen
    btn.setAttribute("aria-expanded", "false");
    if (popTimer !== null) { clearT(popTimer); popTimer = null; }
    pointerInPop = false;
    win.removeEventListener("pointerdown", onPopOutside, true);
    win.removeEventListener("keydown", onPopKey, true);
    holdAwake(false);
    syncVisibility();
    if (restoreFocus && btn.focus) btn.focus({ preventScroll: true });
  }

  function openPopup(which) {
    if (openPop === which) return;
    closePop(false);
    viewSwitch.close(false);
    const [, btn, pop] = POP[which];
    openPop = which;
    pop.hidden = false;
    pop.dataset.afterglowEsc = "open";
    btn.setAttribute("aria-expanded", "true");
    keepPopOnScreen(win, pop);
    holdAwake(true);
    syncVisibility();
    win.addEventListener("pointerdown", onPopOutside, true);
    win.addEventListener("keydown", onPopKey, true);
    armPopIdle();
  }

  // ---- volume ----
  function showVolume(v) {
    const pct = Math.round(clamp01(v) * 100);
    if (pct !== lastVolPct) {
      lastVolPct = pct;
      volInput.value = String(pct);
      volInput.style.setProperty("--fill", `${pct}%`);
      volInput.setAttribute("aria-valuetext", `${pct}%`);
      volBtn.title = `Volume ${pct}%`;
      volPct.textContent = `${pct}%`;
    }
    const icon = volumeIcon(v);
    if (icon !== lastVolIcon) {
      lastVolIcon = icon;
      volBtn.innerHTML = ICONS[icon];
    }
  }
  function renderVolume(supported) {
    volWrap.hidden = !supported;
    if (!supported) {
      if (openPop === "volume") closePop(false);
      return;
    }
    const pv = ag.playback && typeof ag.playback.volume === "number" && Number.isFinite(ag.playback.volume) ? clamp01(ag.playback.volume) : null;
    // the player's own report does not pull the slider back while it is being used
    if (pv !== null && !volDragging && Date.now() >= volBusyUntil) {
      volume = pv;
      showVolume(pv);
    } else if (lastVolPct < 0) {
      showVolume(volume === null ? 0.5 : volume);
    }
  }
  function userVolume(v, final) {
    volume = clamp01(v);
    volBusyUntil = Date.now() + VOLUME_BUSY_MS;
    showVolume(volume);
    if (final) sender.flush(volume);
    else sender.push(volume);
  }
  function endVolDrag() {
    if (!volDragging) return;
    volDragging = false;
    win.removeEventListener("pointerup", endVolDrag, true);
    win.removeEventListener("pointercancel", endVolDrag, true);
    userVolume(Number(volInput.value) / 100, true);
  }
  const onVolInput = () => { userVolume(Number(volInput.value) / 100, false); armPopIdle(); };
  const onVolChange = () => { userVolume(Number(volInput.value) / 100, true); };
  function onVolDown() {
    volDragging = true;
    win.addEventListener("pointerup", endVolDrag, true);
    win.addEventListener("pointercancel", endVolDrag, true);
  }
  function onVolClick(e) {
    if (openPop === "volume") closePop(true);
    else openPopup("volume");
    if (e.detail > 0 && openPop !== "volume" && volBtn.blur) volBtn.blur();
  }
  function onVolWheel(e) {
    if (!flagsNow().volume) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
    if (!dir) return;
    userVolume(stepVolume(volume === null ? 0.5 : volume, dir), false);
    if (openPop === "volume") armPopIdle();
  }
  function onVolKey(e) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    userVolume(stepVolume(volume === null ? 0.5 : volume, e.key === "ArrowUp" ? 1 : -1), false);
  }
  const onPopEnter = () => { pointerInPop = true; };
  const onPopLeave = () => { pointerInPop = false; if (openPop !== null) armPopIdle(); };

  // ---- DOM events ----
  function onBarClick(e) {
    const btn = e.target?.closest?.("button[data-act]");
    if (!btn || btn.hidden) return;
    const act = btn.dataset.act;
    const f = flagsNow();
    if (f[act]) ag.control(act);
    if (e.detail > 0) btn.blur();
  }

  function fracFromEvent(e) {
    const r = trackEl.getBoundingClientRect();
    return r.width ? clamp01((e.clientX - r.left) / r.width) : 0;
  }

  function onPointerDown(e) {
    if (e.button !== 0 || !canSeekNow()) return;
    drag.active = true;
    drag.pointerId = e.pointerId;
    drag.trackId = ag.track ? ag.track.id : null;
    drag.frac = fracFromEvent(e);
    measureBar();
    progressWrap.classList.add("ag-cb-dragging");
    try { hitEl.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
    renderProgress(Date.now());
    syncVisibility();
  }

  function onPointerMove(e) {
    if (!drag.active || e.pointerId !== drag.pointerId) return;
    drag.frac = fracFromEvent(e);
    renderProgress(Date.now());
  }

  function finishDrag(e, commit) {
    if (!drag.active) return;
    if (e && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
    if (commit && e) drag.frac = fracFromEvent(e);
    const startTrackId = drag.trackId;
    const frac = drag.frac;
    cancelDrag();
    const t = ag.track;
    if (commit && t && t.id === startTrackId && canSeekNow()) {
      const ms = seekMsFromFraction(frac, t.duration_ms);
      if (ms !== null) requestSeek(ms);
    }
    if (visible) renderProgress(Date.now());
    syncVisibility();
  }

  const onPointerUp = (e) => finishDrag(e, true);
  const onPointerCancel = (e) => finishDrag(e, false);
  const onLostCapture = () => { if (drag.active) finishDrag(null, false); };

  // Keys on the seek slider: the views' own 5 s arrows, 30 s for a page, and the ends for Home and
  // End. Through requestSeek, so the slider and the view's own keys hold the same position. Space
  // keeps its meaning here too (the slider is no button, so the page-wide shortcut skips it).
  function onHitKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " || e.code === "Space") {
      e.preventDefault();
      if (!e.repeat && flagsNow().play_pause) ag.control("play_pause");
      return;
    }
    if (!canSeekTo()) return;
    const dur = trackDur();
    const pos = shownPositionMs();
    let to = null;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") to = pos - SEEK_KEY_STEP_MS;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") to = pos + SEEK_KEY_STEP_MS;
    else if (e.key === "PageDown") to = pos - SEEK_PAGE_STEP_MS;
    else if (e.key === "PageUp") to = pos + SEEK_PAGE_STEP_MS;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = dur > 0 ? dur : null;
    if (to === null) return;
    e.preventDefault();
    requestSeek(to);
  }

  function onMouseEnter() {
    hovering = true;
    syncVisibility();
  }
  function onMouseLeave() {
    hovering = false;
    syncVisibility();
  }

  // The pointer left the window from over the bar (another monitor, a fast flick): the bar's own
  // mouseleave may not arrive, so the hover must not stay stuck on.
  function onDocLeave(e) {
    if (e && e.type === "mouseout" && e.relatedTarget != null) return;
    onMouseLeave();
  }

  function onIdle(e) {
    cursorIdle = !!(e.detail && e.detail.idle);
    if (!cursorIdle) {
      endKeyboardReveal(); // the mouse is driving again
      wake(true);
    }
    syncVisibility();
  }
  let lastPlace = 0;
  const onActivity = () => {
    endKeyboardReveal();
    wake(false);
    // the view's own cards come and go: look again as the mouse moves (not more than 4 times a second)
    if (prefs.position === "top" && visible) {
      const now = Date.now();
      if (now - lastPlace > 250) { lastPlace = now; placeTop(); }
    }
  };
  // a panel or pop-up opened or closed (cursor.js keeps the screen awake while one is open)
  function onHold(e) {
    holds = Math.max(0, holds + (e && e.detail && e.detail.hold ? 1 : -1));
    wake(true);
    syncVisibility();
  }

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== " " && e.code !== "Space") return;
    if (isEditableOrControlTarget(e)) return;
    e.preventDefault();
    if (!e.repeat && flagsNow().play_pause) ag.control("play_pause");
  }

  function onKeyUp(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== " " && e.code !== "Space") return;
    if (isEditableOrControlTarget(e)) return;
    e.preventDefault();
  }

  // What the browser itself makes of the bar's visibility just now: the bar can be shown (`visible`)
  // while the fade's visibility transition has not finished, and the keyboard must still get in then.
  function visibilityNow() {
    let visibility = null;
    if (typeof win.getComputedStyle === "function") {
      try {
        const cs = win.getComputedStyle(root);
        if (cs && typeof cs.visibility === "string") visibility = cs.visibility;
      } catch { visibility = null; }
    }
    let transitioning = false;
    if (typeof root.getAnimations === "function") {
      try {
        transitioning = root.getAnimations().some((a) =>
          !!a && a.transitionProperty === "visibility" && a.playState !== "finished");
      } catch { transitioning = false; }
    }
    return { visibility, transitioning };
  }

  // ---- keyboard access to the bar (it hides with the mouse) ----
  // Tab shows the bar before the browser moves focus, so its buttons are in the tab order the
  // moment they are needed; the reveal ends as soon as the mouse is used again. A bar the pointer
  // has only just woken is not shown yet: its visibility is still on its way in.
  function onTabKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== "Tab") return;
    if (!needsKeyboardReveal({ visible, ...visibilityNow() })) return;
    tabRevealed = true;
    syncVisibility();
    if (!visible) {
      tabRevealed = false; // nothing to show: no track, no buttons
      syncVisibility();
    }
  }
  function onBarFocusIn() {
    tabRevealed = false;
    if (focusWithin) return;
    focusWithin = true;
    syncVisibility();
  }
  function onBarFocusOut(e) {
    if (e && e.relatedTarget && within(e.relatedTarget, root)) return; // another control in the bar
    if (!focusWithin && !tabRevealed) return;
    focusWithin = false;
    tabRevealed = false;
    syncVisibility();
  }
  function endKeyboardReveal() {
    if (!tabRevealed) return;
    tabRevealed = false;
    syncVisibility();
  }

  function onMediaChange() { syncReduced(); }

  btnGroup.addEventListener("click", onBarClick);
  volBtn.addEventListener("click", onVolClick);
  volBtn.addEventListener("keydown", onVolKey);
  volInput.addEventListener("input", onVolInput);
  volInput.addEventListener("change", onVolChange);
  volInput.addEventListener("pointerdown", onVolDown);
  volWrap.addEventListener("mouseenter", onPopEnter);
  volWrap.addEventListener("mouseleave", onPopLeave);
  volWrap.addEventListener("wheel", onVolWheel, { passive: false });
  hitEl.addEventListener("pointerdown", onPointerDown);
  hitEl.addEventListener("keydown", onHitKey);
  hitEl.addEventListener("pointermove", onPointerMove);
  hitEl.addEventListener("pointerup", onPointerUp);
  hitEl.addEventListener("pointercancel", onPointerCancel);
  hitEl.addEventListener("lostpointercapture", onLostCapture);
  root.addEventListener("mouseenter", onMouseEnter);
  root.addEventListener("mouseleave", onMouseLeave);
  root.addEventListener("focusin", onBarFocusIn);
  root.addEventListener("focusout", onBarFocusOut);
  doc.addEventListener("mouseleave", onDocLeave);
  doc.addEventListener("mouseout", onDocLeave);
  doc.addEventListener("visibilitychange", onVisibility);
  win.addEventListener("afterglow:idle", onIdle);
  win.addEventListener("afterglow:hold-awake", onHold);
  for (const t of ACTIVITY_EVENTS) win.addEventListener(t, onActivity, { passive: true });
  win.addEventListener("keydown", onKeyDown);
  win.addEventListener("keyup", onKeyUp);
  // capture: the bar is shown before the browser picks what Tab moves to
  win.addEventListener("keydown", onTabKey, true);
  win.addEventListener("resize", remeasure);
  win.addEventListener("resize", placeTop);
  win.addEventListener("resize", measureSpace);
  if (mq && mq.addEventListener) mq.addEventListener("change", onMediaChange);

  // ---- Afterglow client subscriptions ----
  const unsubs = [
    ag.on("track", () => {
      const nextId = ag.track ? ag.track.id : null;
      if (nextId !== trackId) {
        trackId = nextId;
        cancelDrag();
        clearPending();
        lastElapsed = "";
        lastTotal = "";
        lastFill = "";
        lastThumb = "";
        lastFillX = NaN;
      }
      syncAccent();
      placeTop();
      renderControls();
    }),
    ag.on("playback", (msg) => {
      if (msg && msg.reason === "seek") onSeekReport(msg);
      renderControls();
    }),
    // the view button shows once this window's monitor is known: the bar may show for it alone
    ag.on("monitors", () => { syncExtras(); syncVisibility(); }),
    ag.on("settings", () => {
      syncAccent();
      syncReduced();
      syncPrefs();
    }),
  ];

  // Initial sync (in case ag already received state before mountControlBar).
  syncReduced();
  syncAccent();
  syncPrefs();
  renderControls();
  syncExtras();

  return {
    // Seek the song to `ms` (clamped to it) and hold that position until the player reports it,
    // shared with the bar's own drag. false when the player cannot seek now.
    seek(ms) { return canSeekTo() && requestSeek(ms); },
    // The position the bar shows: a seek just asked for (moving on while playing), else the live one.
    positionMs(now = Date.now()) {
      return shownPositionMs(now);
    },
    // Look again after the view changed an added button's `hidden` or its own layout (the room the
    // bar takes, where it sits under the view's top elements).
    refresh() {
      syncExtras();
      placeTop();
      measureSpace();
      syncVisibility();
    },
    // Add an extra round button at the right end of the bar (returns the button element).
    // `pressed` (true/false) makes it a toggle: it is lit while its aria-pressed is "true".
    addButton({ id, label, icon, onClick, pressed } = {}) {
      const btn = el("button", "ag-cb-btn ag-cb-extra", { type: "button" });
      if (id) btn.dataset.cbId = String(id);
      if (typeof pressed === "boolean") btn.setAttribute("aria-pressed", String(pressed));
      if (label) {
        btn.title = label;
        btn.setAttribute("aria-label", label);
      }
      setButtonIcon(doc, btn, icon);
      if (typeof onClick === "function") {
        btn.addEventListener("click", (e) => {
          onClick(e);
          if (e.detail > 0) btn.blur();
        });
      }
      extrasEl.appendChild(btn);
      syncExtras();
      syncVisibility();
      return btn;
    },

    destroy() {
      visible = false;
      stopLoop();
      cancelDrag();
      clearPending();
      closePop(false);
      viewSwitch.destroy();
      endVolDrag();
      clearAwake();
      sender.cancel();
      for (const unsub of unsubs) {
        try { unsub(); } catch { /* ignore */ }
      }
      if (resizeObs) {
        try { resizeObs.disconnect(); } catch { /* ignore */ }
      }
      btnGroup.removeEventListener("click", onBarClick);
      win.removeEventListener("afterglow:hold-awake", onHold);
      for (const t of ACTIVITY_EVENTS) win.removeEventListener(t, onActivity);
      hitEl.removeEventListener("pointerdown", onPointerDown);
      hitEl.removeEventListener("keydown", onHitKey);
      hitEl.removeEventListener("pointermove", onPointerMove);
      hitEl.removeEventListener("pointerup", onPointerUp);
      hitEl.removeEventListener("pointercancel", onPointerCancel);
      hitEl.removeEventListener("lostpointercapture", onLostCapture);
      root.removeEventListener("mouseenter", onMouseEnter);
      root.removeEventListener("mouseleave", onMouseLeave);
      root.removeEventListener("focusin", onBarFocusIn);
      root.removeEventListener("focusout", onBarFocusOut);
      doc.removeEventListener("mouseleave", onDocLeave);
      doc.removeEventListener("mouseout", onDocLeave);
      doc.removeEventListener("visibilitychange", onVisibility);
      win.removeEventListener("afterglow:idle", onIdle);
      win.removeEventListener("keydown", onKeyDown);
      win.removeEventListener("keyup", onKeyUp);
      win.removeEventListener("keydown", onTabKey, true);
      win.removeEventListener("resize", remeasure);
      win.removeEventListener("resize", placeTop);
      win.removeEventListener("resize", measureSpace);
      if (mq && mq.removeEventListener) mq.removeEventListener("change", onMediaChange);
      root.remove();
    },
  };
}
