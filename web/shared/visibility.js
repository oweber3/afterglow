const styled = new WeakSet();

function pauseCssWhenHidden(doc) {
  if (!doc?.head || styled.has(doc)) return;
  styled.add(doc);
  const style = doc.createElement("style");
  style.textContent = `
:root.ag-page-hidden, :root.ag-page-hidden *,
:root.ag-page-hidden::before, :root.ag-page-hidden::after,
:root.ag-page-hidden *::before, :root.ag-page-hidden *::after {
  animation-play-state: paused !important;
}`;
  doc.head.append(style);
  const sync = () => doc.documentElement.classList.toggle("ag-page-hidden", doc.visibilityState === "hidden");
  doc.addEventListener("visibilitychange", sync);
  sync();
}

// Run at most one queued frame. Keep the browser's timestamps so that a view can read the
// current playback position on return, without replaying any of the missed frames.
export function startVisibleLoop(callback, {
  doc = globalThis.document, win = globalThis, wanted = () => true,
} = {}) {
  pauseCssWhenHidden(doc);
  let id = null, stopped = false;
  const shouldRun = () => !stopped && doc?.visibilityState !== "hidden" && wanted();

  function frame(now) {
    id = null;
    if (!shouldRun()) return;
    id = win.requestAnimationFrame(frame);
    callback(now);
  }

  function sync() {
    if (shouldRun()) {
      if (id === null) id = win.requestAnimationFrame(frame);
    } else if (id !== null) {
      win.cancelAnimationFrame(id);
      id = null;
    }
  }

  doc?.addEventListener("visibilitychange", sync);
  sync();
  return {
    sync,
    stop() {
      stopped = true;
      doc?.removeEventListener("visibilitychange", sync);
      sync();
    },
  };
}
