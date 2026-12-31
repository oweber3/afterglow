// Home page: pure logic (no DOM), tested by test/home-model.test.mjs.

import { prettySourceApp, viewLabel, VIEW_CHOICES } from "../../settings/renderer/model.mjs";

export { viewLabel };

const MOCK_SOURCE = "Mock Feed";

// Windows: "AppleInc.AppleMusicWin_...!App"; macOS: the Music app's bundle id "com.apple.Music".
export const isAppleMusic = (id) => /applemusic|^com\.apple\.music$/i.test(String(id || ""));

// A player's app id (as Windows reports it) in plain words.
// "Spotify.exe" -> "Spotify", "MSEdge" -> "Microsoft Edge", ...
export function playerName(id) {
  if (!id) return null;
  const s = String(id);
  if (s === MOCK_SOURCE) return "the mock feed";
  if (isAppleMusic(s)) return "Apple Music";
  if (/msedge/i.test(s)) return "Microsoft Edge";
  if (/chrome/i.test(s)) return "Google Chrome";
  if (/firefox/i.test(s)) return "Firefox";
  if (/vlc/i.test(s)) return "VLC";
  if (/zunemusic|zunevideo|groove/i.test(s)) return "Windows Media Player";
  if (/tidal/i.test(s)) return "TIDAL";
  if (/deezer/i.test(s)) return "Deezer";
  if (/amazon\s*music|amazonmusic/i.test(s)) return "Amazon Music";
  if (/youtube/i.test(s)) return "YouTube Music";
  return prettySourceApp(s);
}

// What the "Now playing" card says. Inputs:
//   backend:   'starting' | 'running' | 'restarting' | 'failed' (the app's backend process)
//   connected: the app's connection to the backend is open
//   status:    the backend's last `status` message (or null)
// Returns { kind, tone, title, detail, showTrack }.
//   tone: 'ok' (green), 'wait' (amber), 'warn' (amber, needs you), 'bad' (red)
//   platform:  process.platform of the app ("darwin": Mac wording)
export function connectionView({ backend = "running", connected = false, status = null, platform = "win32" } = {}) {
  if (backend === "failed") {
    return {
      kind: "failed", tone: "bad", showTrack: false,
      title: "The lyrics service stopped",
      detail: "Afterglow couldn't keep its background service running. Quit Afterglow and start it again.",
    };
  }
  if (backend === "restarting") {
    return {
      kind: "restarting", tone: "wait", showTrack: false,
      title: "Restarting the lyrics service…",
      detail: "It stopped unexpectedly and is starting again. This takes a few seconds.",
    };
  }
  if (!connected) {
    if (backend === "starting") {
      return {
        kind: "starting", tone: "wait", showTrack: false,
        title: "Starting…",
        detail: "Getting the lyrics service ready. This takes a few seconds.",
      };
    }
    return {
      kind: "disconnected", tone: "wait", showTrack: false,
      title: "Reconnecting to the lyrics service…",
      detail: "This usually takes a moment. If it stays like this, quit Afterglow and start it again.",
    };
  }
  if (!status || status.type !== "status" || !("track_title" in status)) {
    return {
      kind: "checking", tone: "wait", showTrack: false,
      title: "Checking what's playing…",
      detail: "",
    };
  }
  // macOS asked once whether Afterglow may control Music, and the answer was
  // no: nothing can be read at all, so say how to allow it. It recovers by
  // itself once it is allowed (the backend keeps asking Music).
  if (status.apple_music_permission === "denied") {
    return {
      kind: "no-music-permission", tone: "warn", showTrack: false,
      title: "Afterglow can't see what's playing",
      detail: "macOS hasn't let Afterglow control Music. Allow Afterglow under System Settings > "
        + "Privacy & Security > Automation, then reopen Afterglow if it stays like this.",
    };
  }
  const installed = status.apple_music_installed;
  if (status.track_title) {
    const source = status.source_app;
    const name = playerName(source) || "another player";
    const followsApple = isAppleMusic(source) || source === MOCK_SOURCE;
    const where = source === MOCK_SOURCE ? " (mock feed)" : " in Apple Music";
    if (followsApple) {
      if (status.playing === false) {
        return {
          kind: "paused", tone: "ok", showTrack: true,
          title: `Paused${where}`,
          detail: "",
        };
      }
      return {
        kind: "playing", tone: "ok", showTrack: true,
        title: `Playing${where}`,
        detail: "",
      };
    }
    return {
      kind: "other", tone: "warn", showTrack: true,
      title: `Following ${name} instead of Apple Music`,
      detail: installed === false
        ? `Afterglow is made for Apple Music, which doesn't seem to be installed. It shows what ${name} is playing for now.`
        : `Afterglow follows Apple Music whenever it's open with a song. Until then it shows what ${name} is playing.`,
    };
  }
  if (status.apple_music_open === true) {
    return {
      kind: "idle", tone: "warn", showTrack: false,
      title: "Apple Music is open",
      detail: "Play a song in Apple Music and the lyrics show up.",
    };
  }
  if (installed === false) {
    return {
      kind: "not-installed", tone: "warn", showTrack: false,
      title: "Apple Music isn't installed",
      detail: platform === "darwin"
        ? "Afterglow shows lyrics for Apple Music, and the Music app wasn't found on this Mac."
        : "Afterglow shows lyrics for Apple Music. Get Apple Music from the Microsoft Store, then play a song.",
    };
  }
  return {
    kind: "nothing", tone: "warn", showTrack: false,
    title: "Nothing is playing",
    detail: "Open Apple Music and play a song.",
  };
}

// What the preview says while no look can load into it yet: the lyrics service is
// starting, or Home is waiting for the connection again. Once connected the
// drawing can stand alone until the first frame is ready.
//   backend: 'starting' | 'running' | 'restarting' | 'failed' (the app's backend process)
export function previewNote({ backend = "running", connected = false, unknown = false } = {}) {
  if (unknown) return "Preview unavailable for this look.";
  if (connected) return "";
  switch (backend) {
    case "starting": return "Starting the lyrics service…";
    case "restarting": return "Restarting the lyrics service…";
    case "failed": return "The lyrics service stopped";
    default: return "Reconnecting to the lyrics service…";
  }
}

// Afterglow's amber: the window's own colour with no song, and the light of a look
// Home has no drawing of.
export const BRAND_ACCENT = "#f2955a";

// What Home says and draws for each look: [description, colour, ember, violet]. The
// looks themselves are VIEW_CHOICES (the settings page's one list of the views the
// backend accepts), so Home offers every look and a new one reaches it by name. This
// only adds the words and the light; a look missing here still shows, in the amber.
const LOOK_DETAILS = {
  album_art: ["Sleeve notes for the song you are hearing.", "#f0d9b5", "#c99a63", "#a5764a"],
  aura: ["Each word arrives in its own soft haze.", "#ff9fb0", "#e05f8a", "#b25fd0"],
  bubbles: ["Words rise in small spheres of light.", "#ffb23a", "#e2723c", "#c9473f"],
  cascade: ["The line falls into place, one word at a time.", "#b98cff", "#7a5cff", "#4f6bff"],
  constellation: ["Words come out one by one, like stars.", "#cfd9ff", "#7f8fd0", "#6a6fc0"],
  eclipse: ["Album-colored space with an eclipse that can cross between your screens.", "#ff8a5c", "#c2452d", "#2a0906"],
  glass: ["Light bends through every word as it lands.", "#8fe8f2", "#4fb9d0", "#5a8be0"],
  kinetic: ["Big, bold words that land on the beat.", "#ff7a4d", "#ff4d3d", "#ffb23a"],
  lens: ["One word at a time, held in the light.", "#ffd166", "#e8a03a", "#e86a3a"],
  liquid: ["Words drift out of the dark and settle.", "#7ce6c8", "#37a99b", "#4fb0e0"],
  map: ["The song walks you across a city at night.", "#9cc4ff", "#5a86d6", "#7a6cf0"],
  neon: ["A thin, hot current runs through every word.", "#ff5f9e", "#c23a86", "#9b57ff"],
  notifications: ["The lyrics come in as a stack of notifications.", "#b8a6ff", "#7d6bff", "#4fd0e0"],
  vinyl: ["The album on the turntable, the words on the wall.", "#f0b06a", "#b5562c", "#7a3a1c"],
  ribbon: ["The line unspools like one long thread of light.", "#ffa06b", "#ff7a52", "#ff4f7a"],
};

// Home's gallery: every look, in its approved order (by name).
export const HOME_LOOKS = VIEW_CHOICES
  .map(({ value, label }) => {
    const [description = "", colour = BRAND_ACCENT, ember = BRAND_ACCENT, violet = BRAND_ACCENT] =
      LOOK_DETAILS[value] || [];
    return { view: value, name: label, description, colour, ember, violet };
  })
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const looks = new Map(HOME_LOOKS.map((look) => [look.view, look]));

// The look an id names, with its name, words and light. An id Home has no look for (a
// newer backend's look, say) keeps its own name and the amber: it never borrows another
// look's label or drawing. `unknown` marks it for the gallery.
export function lookFor(view) {
  const known = looks.get(view);
  if (known) return known;
  const name = typeof view === "string" && view.trim() ? view : "Unknown look";
  return { view, name, description: "", colour: BRAND_ACCENT, ember: BRAND_ACCENT, violet: BRAND_ACCENT, unknown: true };
}

// A look id a screen can show: anything but Off. Ids Home can't draw still count, so a
// screen keeps its own look's name rather than being called Kinetic.
const isLookView = (view) => typeof view === "string" && view.trim() !== "" && view !== "off";

export function screenLook(screen, rememberedView, fallbackView = "kinetic") {
  const configured = screen?.view;
  const candidates = screen?.active ? [configured, rememberedView, fallbackView] : [rememberedView, configured, fallbackView];
  return candidates.find(isLookView) ?? "kinetic";
}

export function toggledScreenView(screen, selectedView, rememberedView) {
  return screen.active ? "off" : screenLook(screen, rememberedView, selectedView);
}

export function galleryLooks(favourites, filter) {
  return filter ? HOME_LOOKS.filter((look) => favourites.includes(look.view)) : HOME_LOOKS;
}

// Whether a scrolling box still has more below what it shows: the gallery fades its bottom
// edge while so (picker.mjs sets .has-more), so a row cut in half reads as "there is more".
// box: anything with scrollTop, scrollHeight and clientHeight (an element, or a stand-in).
export function hasMoreBelow(box, slack = 4) {
  const scrollTop = Number(box?.scrollTop) || 0;
  const scrollHeight = Number(box?.scrollHeight) || 0;
  const clientHeight = Number(box?.clientHeight) || 0;
  if (scrollHeight <= clientHeight) return false;
  return scrollHeight - (scrollTop + clientHeight) > slack;
}

export function nextLook(view, direction, looks = HOME_LOOKS) {
  if (!looks.length) return null;
  const index = looks.findIndex((look) => look.view === view);
  const start = index === -1 && direction < 0 ? 0 : index;
  return looks[(start + direction + looks.length) % looks.length].view;
}

export function screenTitle({ displayName, number }) {
  return (typeof displayName === "string" && displayName.trim()) || `Screen ${number}`;
}

export function homeRoomMode(previous, showTrack, playing) {
  if (showTrack) return playing === true ? "playing" : "paused";
  return previous && previous !== "idle" ? "ended" : "idle";
}

const screenNumbers = new Intl.ListFormat("en", { type: "conjunction" });

export function primaryLabel(fullScreen, screens = []) {
  const targets = screens.filter((screen) => screen.active).map((screen) => screen.number).sort((a, b) => a - b);
  if (!targets.length) {
    if (fullScreen) return "Stop lyrics";
    return screens.length ? "Turn on a screen first" : "Looking for screens…";
  }
  const verb = fullScreen ? "Stop lyrics" : "Show lyrics";
  if (screens.length === 1) return verb;
  if (screens.length === 2 && targets.length === 2) return `${verb} on both screens`;
  if (targets.length === screens.length) return `${verb} on all ${targets.length} screens`;
  if (targets.length === 1) return `${verb} on screen ${targets[0]}`;
  return `${verb} on screens ${screenNumbers.format(targets.map(String))}`;
}

// Where the app keeps running with no window: the tray (Windows) or the menu bar (Mac).
export function trayPlace(platform = "win32") {
  return platform === "darwin"
    ? { short: "menu bar icon", long: "the menu bar (the ring icon at the top right of the screen)" }
    : { short: "tray", long: "the tray (bottom right of the taskbar)" };
}

// What closing this window does, for the small note at the bottom.
export function closeNote({ closeQuits = false, platform = "win32" } = {}) {
  return closeQuits
    ? "Closing this window quits Afterglow."
    : `Closing this window keeps Afterglow running in ${trayPlace(platform).long}.`;
}

// The "How it works" panel's two lines around the hotkey table.
export function howHints(platform = "win32") {
  const mac = platform === "darwin";
  return {
    keys: mac ? "These keys work in any app (⌃ Control, ⌥ Option):" : "These keys work from anywhere in Windows:",
    tray: mac
      ? "Afterglow keeps running in the menu bar (the ring icon at the top right of the screen). Click it for the same actions, and to quit."
      : "Afterglow keeps running in the tray (the icon at the bottom right of the taskbar). Click it for quick controls; right-click it for every action, and to quit.",
  };
}

// Why the glow can't follow the beat, when the backend says so (`status.audio`
// is "unavailable" and `status.audio_reason` explains it in words): macOS
// refusing system audio, or a capture that failed. "" when there is nothing to
// say (audio works, or an older backend).
export function audioNotice(status) {
  if (!status || status.audio !== "unavailable") return "";
  const reason = status.audio_reason;
  return typeof reason === "string" && reason.trim() ? reason : "";
}

// Track line: "Title — Artist".
export function trackLine(status, track) {
  const title = (status && status.track_title) || (track && track.title) || "";
  const artist = (status && status.track_artist) || (track && track.artist) || "";
  return { title, artist };
}

// The cover's URL (the backend serves it), or null.
export function artUrl(track, httpOrigin) {
  const u = track && track.art_url;
  if (typeof u !== "string" || !u) return null;
  if (/^https?:\/\//i.test(u)) return u;
  if (!httpOrigin || !u.startsWith("/")) return null;
  return httpOrigin.replace(/\/+$/, "") + u;
}

// -- first-time setup ------------------------------------------------------------------
// Welcome, Apple Music, a view per screen, preferences (when the app sends them), getting around.

// The steps to show, in order. setupPrefs: the main process's `setupPrefs` (none: no
// preferences step, e.g. an older main process).
export function setupSteps(setupPrefs) {
  const steps = ["welcome", "music", "screens"];
  if (setupPrefs && typeof setupPrefs === "object") steps.push("prefs");
  steps.push("around");
  return steps;
}

// The step after a Next (+1) or Back (-1), kept within 1..count.
// The opening's line of light: one lap of the window edge in pixels, from the top centre,
// clockwise. Drawn at the window's real size, because a stretched path with a non-scaling
// stroke ends its dash early (it stopped two-thirds of the way round on the bigger Home).
export function setupTracePath(width, height, inset = 1.5, radius = 8) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  const i = Math.min(inset, w / 2, h / 2);
  const r = Math.max(0, Math.min(radius, w / 2 - i, h / 2 - i));
  const n = (v) => Math.round(v * 100) / 100;
  const L = i, T = i, R = w - i, B = h - i;
  return `M${n(w / 2)} ${n(T)}H${n(R - r)}Q${n(R)} ${n(T)} ${n(R)} ${n(T + r)}V${n(B - r)}Q${n(R)} ${n(B)} ${n(R - r)} ${n(B)}`
    + `H${n(L + r)}Q${n(L)} ${n(B)} ${n(L)} ${n(B - r)}V${n(T + r)}Q${n(L)} ${n(T)} ${n(L + r)} ${n(T)}Z`;
}

export function setupStep(step, delta, count) {
  const n = Number.isInteger(step) ? step : 1;
  return Math.min(count, Math.max(1, n + delta));
}

// The glass bar under each step: the quiet button on the left, the main one(s) on the right.
// [{ action, label, main }]; actions: skip, back, next, done, start.
export function setupBar(step, count) {
  const left = step === 1 ? { action: "skip", label: "Skip setup" } : { action: "back", label: "Back" };
  if (step === 1) return { left, right: [{ action: "next", label: "Get started", main: true }] };
  if (step >= count) return { left, right: [{ action: "done", label: "Home screen" }, { action: "start", label: "Start full screen", main: true }] };
  return { left, right: [{ action: "next", label: "Next", main: true }] };
}

// Step 2: how Afterglow works with Apple Music. No live status: it needs nothing from the
// user here, and Next always works. On a Mac, a line about the two macOS permission prompts.
export function setupMusicCopy(platform = "win32") {
  const mac = platform === "darwin";
  return {
    lead: "There's nothing to connect or sign in to. Afterglow follows whatever Apple Music is playing.",
    rows: [
      { icon: "play", title: "Play any song in Apple Music", text: "On this computer, whenever you like." },
      { icon: "follow", title: "Afterglow picks it up automatically", text: "Including skips, pauses and seeking." },
      { icon: "lyrics", title: "Synced lyrics, full screen", text: "Each line lights up as it's sung." },
    ],
    note: mac ? "macOS will ask whether Afterglow may control Music and record system audio (for the glow's beat). Choose Allow for both." : "",
  };
}

// Step 4: the preferences. setupPrefs: { openAtLogin: { supported, on }, startFullScreen,
// closeQuits, autoUpdate } from the main process. Returns [{ key, title, text, on }];
// "keep running" is the opposite of close_quits. A row the app can't change is left out.
export function setupPrefRows(setupPrefs, platform = "win32") {
  const p = setupPrefs && typeof setupPrefs === "object" ? setupPrefs : {};
  const where = platform === "darwin" ? "the menu bar" : "the tray";
  const rows = [];
  const login = p.openAtLogin;
  if (login && login.supported) {
    rows.push({ key: "openAtLogin", title: "Open Afterglow when I sign in", text: `It waits quietly in ${where} until you need it.`, on: Boolean(login.on) });
  }
  if (typeof p.startFullScreen === "boolean") {
    rows.push({ key: "startFullScreen", title: "Go straight to full screen when it opens", text: "Skip the home window and show lyrics right away.", on: p.startFullScreen });
  }
  if (typeof p.closeQuits === "boolean") {
    rows.push({ key: "keepRunning", title: "Keep running when I close the window", text: `Afterglow stays in ${where}. Turn off to quit on close.`, on: !p.closeQuits });
  }
  if (typeof p.autoUpdate === "boolean") {
    rows.push({
      key: "autoUpdate",
      title: "Install updates automatically",
      text: "New versions install the next time Afterglow starts.",
      on: p.autoUpdate,
    });
  }
  return rows;
}

// Step 3 (screens): the line under the title. screens: the home window's screens list.
export function setupScreensLead(screens = []) {
  if (!screens.length) return "Looking for your screens…";
  if (screens.length === 1) return "Choose how lyrics appear on your screen. You can change the look anytime on Home.";
  return "Pick a starting look for all your screens. You can give each screen its own look on Home.";
}

// The look step's choices: every view (it applies to all screens, so no Off).
export function setupViewOptions() {
  return [...VIEW_CHOICES];
}

// The look the look step shows: the first screen that is on (screens sorted), else Kinetic.
export function setupLook(sortedScreens = []) {
  const on = sortedScreens.find((s) => s && s.active && VIEW_CHOICES.some((c) => c.value === s.view));
  return on ? on.view : "kinetic";
}

// The last step: how to get around. [{ keys, text }].
export function setupTips(platform = "win32") {
  const mac = platform === "darwin";
  const k = (s) => (mac ? s.replace("Ctrl+Alt+", "⌃⌥") : s);
  return [
    { keys: "Esc", text: "Return to Home from a lyric screen." },
    { keys: "Move the mouse", key: false, text: "Exit full screen and Settings buttons show up in the top-left corner." },
    { keys: k("Ctrl+Alt+F"), text: "Start or stop full screen from any app." },
    { keys: `${k("Ctrl+Alt+1")} / 2 / 3`, text: "Next look on screen 1, 2 or 3." },
    { keys: "Bubbles", key: false, text: "Click the top of the screen to switch between the song, a clock, both, or nothing." },
    {
      keys: mac ? "Menu bar" : "Tray",
      key: false,
      text: mac
        ? "Afterglow keeps running in the menu bar (the ring icon at the top right). Click it to open Afterglow or quit."
        : "Click the ring in the taskbar for quick controls. Right-click it to quit.",
    },
  ];
}

// -- colour and progress -----------------------------------------------------------------

// The window's accent: the album's colour, made readable on the dark window, plus the
// text colour for a button filled with it. With no song (or no colour): BRAND_ACCENT.
// track: the backend's `track` (color, palette). Returns { accent, onAccent } as "#rrggbb".
export function uiAccent(track) {
  const pick = [track && track.color, ...((track && Array.isArray(track.palette)) ? track.palette : [])]
    .find((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c));
  if (!pick) return { accent: BRAND_ACCENT, onAccent: onColour(BRAND_ACCENT) };
  let [h, s, l] = rgbToHsl(hexRgb(pick));
  // Greys stay grey; colours keep their hue with enough life to read as a colour.
  if (s > 0.12) s = Math.min(0.85, Math.max(0.5, s));
  l = Math.min(0.78, Math.max(0.62, l));
  let accent = rgbHex(hslToRgb(h, s, l));
  // Dark hues (blue, violet) need more light to read on the window.
  while (contrastRatio(accent, WINDOW_BG) < 4.5 && l < 0.92) {
    l += 0.02;
    accent = rgbHex(hslToRgb(h, s, l));
  }
  return { accent, onAccent: onColour(accent) };
}

const WINDOW_BG = "#141015"; // look.css --bg

function luminance(hex) {
  const [r, g, b] = hexRgb(hex).map((c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG contrast ratio of two "#rrggbb" colours (1..21).
export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// Near-black or white, whichever reads better on `hex`.
export function onColour(hex) {
  return contrastRatio(hex, "#16100c") >= contrastRatio(hex, "#ffffff") ? "#16100c" : "#ffffff";
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbHex(rgb) {
  return "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

// Where the song is now, in ms, from the backend's `playback` message (README: "Live
// position"), or null when it isn't for this track or there is none.
export function livePosition(playback, track, now = Date.now()) {
  if (!playback || !track || playback.track_id !== track.id || !Number.isFinite(playback.position_ms)) return null;
  const rate = Number.isFinite(playback.rate) ? playback.rate : 1;
  let pos = playback.playing ? playback.position_ms + (now - (playback.sampled_at_ms || now)) * rate : playback.position_ms;
  pos = Math.max(pos, 0);
  if (Number.isFinite(track.duration_ms) && track.duration_ms > 0) pos = Math.min(pos, track.duration_ms);
  return pos;
}

// 83412 -> "1:23"; 3723000 -> "1:02:03".
export function formatTime(ms) {
  const t = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// A screen's picture size in the home window: `height` px tall, as wide as the screen's
// shape (kept between a tall portrait and a wide ultrawide).
export function tileSize(screen, height = 96) {
  const w = Number(screen && screen.width), h = Number(screen && screen.height);
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9;
  return { width: Math.round(height * Math.min(2.4, Math.max(0.5, ratio))), height };
}

// -- player controls and seekable progress bar -----------------------------------------

export const PENDING_SEEK_MS = 1500;
export const PENDING_SEEK_SETTLE_MS = 80;
export const PENDING_SEEK_MATCH_MS = 1500;
export const KEYBOARD_SEEK_STEP_MS = 5000;
export const KEYBOARD_SEEK_END_MARGIN_MS = 1000;

const KEYBOARD_SEEK_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);
export const isKeyboardSeekKey = (key) => KEYBOARD_SEEK_KEYS.has(key);

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// Determine control visibility from `playback.controls` and whether a track exists.
export function visibleControls(controls, hasTrack) {
  if (!hasTrack || !controls || typeof controls !== "object") {
    return { previous: false, play_pause: false, next: false, seek: false };
  }
  return {
    previous: controls.previous === true,
    play_pause: controls.play_pause === true,
    next: controls.next === true,
    seek: controls.seek === true,
  };
}

// Play/Pause button icon key and accessible label.
export function playPauseMeta(playing) {
  return playing ? { icon: "pause", label: "Pause" } : { icon: "play", label: "Play" };
}

// Convert a normalized bar fraction [0, 1] into a seek position in milliseconds,
// or null when the track duration is unknown.
export function seekMsFromFraction(fraction, durationMs) {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return Math.round(clamp01(fraction) * durationMs);
}

// Normalized progress in [0, 1] for the bar fill and thumb.
export function progressFraction(positionMs, durationMs) {
  if (typeof positionMs !== "number" || !Number.isFinite(positionMs)) return 0;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return clamp01(positionMs / durationMs);
}

// Position (ms) displayed on the progress bar: active drag overrides live playback,
// followed by a pending-seek hold until the player catches up.
export function barPositionMs(liveMs, durationMs, dragFraction = null, pendingSeek = null, now = Date.now()) {
  const dur = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const clampPos = (v) => (dur ? Math.min(Math.max(v, 0), dur) : Math.max(v, 0));
  if (typeof dragFraction === "number" && Number.isFinite(dragFraction) && dur > 0) {
    return seekMsFromFraction(dragFraction, dur);
  }
  if (pendingSeek && typeof pendingSeek.ms === "number") {
    const elapsed = pendingSeek.playing && !pendingSeek.held ? Math.max(0, now - pendingSeek.at) : 0;
    return clampPos(pendingSeek.ms + elapsed);
  }
  const live = typeof liveMs === "number" && Number.isFinite(liveMs) ? liveMs : 0;
  return clampPos(live);
}

// Whether a pending seek has either expired or been matched by the backend's live position.
export function shouldClearPendingSeek(pendingSeek, rawPos, now = Date.now()) {
  if (!pendingSeek || typeof pendingSeek.ms !== "number" || pendingSeek.held) return false;
  const age = now - pendingSeek.at;
  if (age > PENDING_SEEK_MS) return true;
  if (typeof rawPos === "number" && Number.isFinite(rawPos)) {
    return Math.abs(rawPos - pendingSeek.ms) < PENDING_SEEK_MATCH_MS && age > PENDING_SEEK_SETTLE_MS;
  }
  return false;
}

// Target position (ms) for ArrowLeft / ArrowRight / Home / End on the focused bar, or null.
export function keyboardSeekMs(
  currentPosMs,
  durationMs,
  key,
  stepMs = KEYBOARD_SEEK_STEP_MS,
  endMarginMs = KEYBOARD_SEEK_END_MARGIN_MS,
) {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return Math.max(0, Math.round(durationMs - endMarginMs));
  const delta = key === "ArrowLeft" ? -stepMs : key === "ArrowRight" ? stepMs : 0;
  if (!delta) return null;
  const cur = typeof currentPosMs === "number" && Number.isFinite(currentPosMs) ? currentPosMs : 0;
  return Math.max(0, Math.min(durationMs, Math.round(cur + delta)));
}

// Keydown step on the seek bar: initial keydown sends immediately; auto-repeat moves
// only the shown position and marks the hold dirty so keyup sends one final seek.
export function stepKeyboardSeek(holdState, { key, repeat = false, currentPosMs, durationMs, trackId = null } = {}) {
  const sameTrack = Boolean(holdState && holdState.trackId === trackId);
  const baseMs = sameTrack && typeof holdState.ms === "number" ? holdState.ms : currentPosMs;
  const ms = keyboardSeekMs(baseMs, durationMs, key);
  if (ms === null) return null;
  if (!repeat) {
    return { ms, send: true, hold: { ms, trackId, dirty: false } };
  }
  const prevDirty = Boolean(sameTrack && holdState.dirty);
  const moved = !sameTrack || ms !== holdState.ms;
  return { ms, send: false, hold: { ms, trackId, dirty: prevDirty || moved } };
}

// Final seek target (ms) when a held seek key is released or loses focus, or null.
export function finishKeyboardSeek(holdState, trackId = null) {
  if (!holdState || !holdState.dirty || holdState.trackId !== trackId || typeof holdState.ms !== "number") {
    return null;
  }
  return holdState.ms;
}
