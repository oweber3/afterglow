import { flattenState, previewSettings, previewUrl } from "../../settings/renderer/model.mjs";

export function homePreviewUrl(origin, view, { visible = true, playing = false, reduced = false } = {}) {
  const source = visible && previewUrl(origin, view);
  if (!source) return null;
  const url = new URL(source);
  // Let the view resolve Auto, Balanced and Full through its usual Quality handling.
  url.searchParams.delete("fps");
  if (playing) {
    url.searchParams.delete("demo");
    url.searchParams.set("embed", "1"); // no player bar inside the preview
  }
  if (reduced) url.searchParams.set("motion", "reduced");
  return url.href;
}

export function demoPreviewSettings(settings, reduced) {
  return { ...previewSettings(flattenState(settings)), reduced_motion: reduced };
}

// The longest a playing preview stays hidden waiting for its song's lyrics (the view's
// "afterglow-preview-settled"): past this it shows whatever the view has, "Loading lyrics…" included.
export const SETTLE_WAIT_MS = 4000;

export function createLivePreview(host, readyHome, { settleWaitMs = SETTLE_WAIT_MS } = {}) {
  let frame = null;
  let loaded = false;
  let demoReady = false;
  let demoOrigin = null;
  let demoSettings = null;
  let previousSettings;
  let previousReduced;
  let sentSettings = "";
  let settleTimer = null;

  function sendSettings() {
    if (!demoReady || sentSettings === demoSettings) return;
    frame.contentWindow.postMessage({
      type: "afterglow-demo", settings: JSON.parse(demoSettings),
    }, demoOrigin);
    sentSettings = demoSettings;
  }

  window.addEventListener("message", (event) => {
    if (frame && event.source === frame.contentWindow && event.data?.type === "afterglow-preview-settled") {
      clearTimeout(settleTimer);
      frame.classList.add("ready");
      return;
    }
    if (!demoOrigin || event.origin !== demoOrigin || event.source !== frame?.contentWindow
        || event.data?.type !== "afterglow-demo-ready") return;
    demoReady = true;
    sendSettings();
    frame.classList.add("ready");
  });

  return function render(view, origin, { visible, playing, reduced, settings }) {
    const url = homePreviewUrl(origin, view, { visible, playing, reduced });
    if (url && !playing && (settings !== previousSettings || reduced !== previousReduced)) {
      demoSettings = JSON.stringify(demoPreviewSettings(settings, reduced));
      previousSettings = settings;
      previousReduced = reduced;
    }
    if (url === (frame?.src ?? null)) {
      sendSettings();
      return;
    }

    // Removing the only iframe stops its clock, frames and socket even if Chromium
    // continues running background tasks in the rest of the window.
    clearTimeout(settleTimer);
    if (frame) {
      frame.remove();
      if (!loaded) readyHome();
    }
    frame = null;
    loaded = false;
    demoReady = false;
    sentSettings = "";
    demoOrigin = url && !playing ? new URL(url).origin : null;
    if (!url) return;

    const next = document.createElement("iframe");
    next.src = url;
    next.title = "Lyric preview";
    next.inert = true;
    next.tabIndex = -1;
    next.setAttribute("aria-hidden", "true");
    next.setAttribute("sandbox", "allow-scripts allow-same-origin");
    next.referrerPolicy = "no-referrer";
    next.addEventListener("load", () => {
      if (frame !== next) return;
      loaded = true;
      // A playing preview waits for the view to have its song's lyrics (or a few seconds),
      // so starting the app doesn't flash "Loading lyrics…" during the launch animation.
      if (playing && !next.classList.contains("ready")) {
        settleTimer = setTimeout(() => { if (frame === next) next.classList.add("ready"); }, settleWaitMs);
      }
      // Home currently resets IPC readiness on subframe loads. Reannounce and
      // recover the latest state after the local view loads.
      readyHome();
    }, { once: true });
    frame = next;
    host.append(next);
  };
}
