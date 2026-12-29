// The Notifications look's lock-screen header (notifications_top): a clock and date ("clock"), or
// a "now playing" card ("song": the cover, the song, the artist and how far it has played, with no
// buttons) at the top of the screen, above the feed. "none": nothing there.
//
// It is plain HTML over the canvas, dressed in the same faked glass the feed's cards are painted
// with (paint.js drawGlass: a shade deepening downwards, a top-lit sheen, a hairline rim), and
// sized from the feed's own unit, so the card is as wide as a notification and reads as one of
// them. Nothing here runs per frame unless something on it changes: the clock is written once a
// minute, the times once a second, the bar only when it moves by a pixel's worth.

import { SIZING } from "./feed.js";
import { METRICS } from "./plan.js";

// Design units of the header, in the feed's unit (paint.js / plan.js sizes are in the same unit).
export const HEADER = Object.freeze({
  scale: 0.82,          // the header's unit, as a share of the feed's, so it sits back a little
  top: 0.045,           // share of the screen above the header
  gap: 18,              // between the clock and the card, and from the header to the feed
  feedTop: 0.28,        // where the feed's band starts with no header (notifications.css)
  feedHeight: 0.56,     // the band's height with no header
  feedFloor: 0.02,      // room the band keeps under it when it moves down
});

// The feed's unit (feed.js NotifyStage) for a band `band` px high in a canvas `width` px wide.
export function feedUnit(band, width, scale) {
  const byHeight = (band * SIZING.bandShare * scale) / SIZING.referenceLine * SIZING.boost;
  return Math.min(byHeight, (width * SIZING.widthShare) / METRICS.columnWidth);
}

// Where the band goes once the header takes `headerBottom` px of a `viewH` px screen: unchanged
// while the header fits above it; else just under the header, as tall as it was where the screen
// has room, and never closer than feedFloor to the bottom.
export function bandPlacement(headerBottom, viewH, gapPx = 0) {
  const top0 = HEADER.feedTop * viewH;
  const height0 = HEADER.feedHeight * viewH;
  const top = Math.max(top0, headerBottom + gapPx);
  const height = Math.min(height0, viewH * (1 - HEADER.feedFloor) - top);
  return { top, height: Math.max(1, height) };
}

// What sits at the top: settings.notifications_top, "none" for anything unknown.
export const TOP_CHOICES = Object.freeze(["none", "clock", "song"]);
export function topChoice(settings) {
  const v = settings ? settings.notifications_top : undefined;
  return TOP_CHOICES.includes(v) ? v : "none";
}

// "9:41" without a day period, as a lock screen shows it; 24-hour where the locale uses it.
export function lockTime(date, locale) {
  try {
    const parts = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).formatToParts(date);
    return parts.filter((p) => p.type !== "dayPeriod").map((p) => p.value).join("").trim();
  } catch {
    return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
}

// "Wednesday, December 9".
export function lockDate(date, locale) {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" }).format(date);
  } catch {
    return date.toDateString();
  }
}

// m:ss, and the remaining time with a minus sign, as a media card prints them.
export function playTimes(positionMs, durationMs) {
  const fmt = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const dur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null;
  const pos = Math.max(0, Math.min(Number.isFinite(positionMs) ? positionMs : 0, dur ?? Infinity));
  return {
    elapsed: fmt(pos),
    remaining: dur === null ? "--:--" : `−${fmt(dur - pos)}`,
    progress: dur === null ? 0 : pos / dur,
  };
}

// Mount the header into `root`. options: settings() -> the feed settings, track() -> the track,
// positionMs() -> the live position, onLayout(headerBottomPx) -> the band moves. Returns
// { update(now), layout(unitPx), cardWidth(px), destroy() }.
export function mountLockScreen(root, options) {
  const doc = root.ownerDocument;
  const el = (tag, cls) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    return node;
  };
  const header = el("header", "lock");
  header.setAttribute("aria-hidden", "true"); // the live region already says what is playing
  const clock = el("div", "lock-clock");
  const dateEl = el("p", "lock-date");
  const timeEl = el("p", "lock-time");
  clock.append(dateEl, timeEl);
  const card = el("div", "np");
  const art = el("div", "np-art");
  const text = el("div", "np-text");
  const title = el("p", "np-title");
  const artist = el("p", "np-artist");
  text.append(title, artist);
  const bar = el("div", "np-bar");
  const fill = el("span", "np-fill");
  bar.append(fill);
  const times = el("div", "np-times");
  const elapsedEl = el("span", "");
  const remainingEl = el("span", "");
  times.append(elapsedEl, remainingEl);
  card.append(art, text, bar, times);
  header.append(clock, card);
  root.append(header);

  let showClock = false;
  let showCard = false;
  let lastMinute = "";
  let lastSecond = "";
  let lastFill = -1;
  let lastTrack = null;
  let lastBottom = -1;

  function settle() {
    clock.hidden = !showClock;
    card.hidden = !showCard;
    header.hidden = !showClock && !showCard;
    const bottom = header.hidden ? 0 : header.getBoundingClientRect().bottom;
    if (Math.abs(bottom - lastBottom) > 0.5) {
      lastBottom = bottom;
      options.onLayout(bottom);
    }
  }

  function syncTrack() {
    const t = options.track();
    const key = t ? `${t.id}|${t.title}|${t.artist}|${t.art_url}` : null;
    if (key === lastTrack) return;
    lastTrack = key;
    title.textContent = t?.title || "Unknown song";
    artist.textContent = t?.artist || "";
    art.style.backgroundImage = t?.art_url ? `url(${JSON.stringify(String(t.art_url))})` : "none";
    art.classList.toggle("empty", !t?.art_url);
    lastSecond = "";
    lastFill = -1;
  }

  function update(nowMs = Date.now()) {
    const s = options.settings() || {};
    const top = topChoice(s);
    const wantClock = top === "clock";
    const track = options.track();
    const wantCard = top === "song" && !!track;
    if (wantClock !== showClock || wantCard !== showCard) {
      showClock = wantClock;
      showCard = wantCard;
      lastMinute = "";
      settle();
    }
    if (showClock) {
      const now = new Date(nowMs);
      const minute = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()} ${now.getHours()}:${now.getMinutes()}`;
      if (minute !== lastMinute) {
        lastMinute = minute;
        timeEl.textContent = lockTime(now);
        dateEl.textContent = lockDate(now);
      }
    }
    if (showCard) {
      syncTrack();
      const { elapsed, remaining, progress } = playTimes(options.positionMs(), track.duration_ms);
      const second = elapsed + remaining;
      if (second !== lastSecond) {
        lastSecond = second;
        elapsedEl.textContent = elapsed;
        remainingEl.textContent = remaining;
      }
      const step = Math.round(progress * 1000);
      if (step !== lastFill) {
        lastFill = step;
        fill.style.transform = `scaleX(${step / 1000})`;
      }
    }
  }

  // The header's unit in px; the band moves after (onLayout).
  function layout(unitPx) {
    header.style.setProperty("--u", `${(unitPx * HEADER.scale).toFixed(3)}px`);
    lastBottom = -1;
    settle();
  }
  // The card's width: a notification's, once the band has its place (only the width: the
  // header's height, and with it the band, does not move).
  function cardWidth(px) {
    header.style.setProperty("--card-w", `${Math.round(px)}px`);
  }

  return {
    update,
    layout,
    cardWidth,
    destroy() { header.remove(); },
  };
}
