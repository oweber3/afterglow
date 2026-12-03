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
          detail: "Press play in Apple Music and the lyrics carry on.",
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

// The line under the big button.
//   fullScreen: lyric windows showing; screens: [{active, ...}]; notice: null | 'no-screens'
export function screensHint({ fullScreen = false, screens = [], notice = null } = {}) {
  const n = screens.filter((s) => s.active).length;
  if (notice === "no-screens" || (screens.length && n === 0)) {
    return "Every screen is switched off. Pick a view for a screen in Settings, then start full screen.";
  }
  if (!screens.length) return "Looking for your monitors…";
  const which = n === 1 ? "1 screen" : `${n} screens`;
  return fullScreen
    ? `Showing lyrics on ${which}. Press Esc on a lyric screen, or Stop full screen, to come back here.`
    : `Full screen covers ${which} with lyrics. Press Esc on any of them to come back here.`;
}

export const primaryLabel = (fullScreen) => (fullScreen ? "Stop full screen" : "Start full screen");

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
      : "Afterglow keeps running in the tray (the icon at the bottom right of the taskbar). Click it for the same actions, and to quit.",
  };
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
// Four steps: welcome, Apple Music, a view per screen, getting around.

export const SETUP_STEPS = 4;

// The step after a Next (+1) or Back (-1), kept within 1..SETUP_STEPS.
export function setupStep(step, delta = 0) {
  const n = Number.isInteger(step) ? step : 1;
  return Math.min(SETUP_STEPS, Math.max(1, n + delta));
}

// Step 2: the line under the title and the Next button's label. kind: connectionView().kind.
export function setupMusicCopy(kind) {
  if (kind === "playing" || kind === "paused" || kind === "other") {
    return { lead: "Afterglow found it. You're all set here.", next: "Next" };
  }
  return {
    lead: "Open Apple Music and start any song. Afterglow finds it by itself, and the card below turns green when it does.",
    next: "I'll do this later",
  };
}

// Step 3: the line under the title. screens: the home window's screens list.
export function setupScreensLead(screens = []) {
  if (!screens.length) return "Looking for your monitors…";
  if (screens.length === 1) return "Afterglow fills your screen with one of these looks. Kinetic is a good place to start.";
  return "Each monitor can show a different look, or none. Bubbles suits a screen turned on its side.";
}

// Step 3's choices for one screen: every view, then Off.
export function setupViewOptions() {
  return [...VIEW_CHOICES, { value: "off", label: "Off" }];
}

// Step 4: how to get around. [{ keys, text }].
export function setupTips(platform = "win32") {
  const mac = platform === "darwin";
  const k = (s) => (mac ? s.replace("Ctrl+Alt+", "⌃⌥") : s);
  return [
    { keys: "Esc", text: "On a lyric screen: back to the home screen." },
    { keys: "Move the mouse", text: "Exit full screen and Settings buttons show up in the top-left corner." },
    { keys: k("Ctrl+Alt+F"), text: "Start or stop full screen from any app." },
    { keys: `${k("Ctrl+Alt+1")} / 2 / 3`, text: "Next look on monitor 1, 2 or 3." },
    { keys: "Bubbles", text: "Click the top of the screen to switch between the song, a clock, both, or nothing." },
    {
      keys: mac ? "Menu bar" : "Tray",
      text: mac
        ? "Afterglow keeps running in the menu bar (the ring icon at the top right). Click it to open Afterglow or quit."
        : "Afterglow keeps running in the tray (bottom right of the taskbar). Click it to open Afterglow; right-click to quit.",
    },
  ];
}
