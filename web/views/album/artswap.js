// The small cover: two <img> layers that cross-fade, plus a placeholder.
// No DOM lookups here; the elements are passed in (tests use stand-ins).
//
// set(url) shows that cover once it has loaded; null shows the placeholder.
// A cover that fails to load never leaves the previous song's cover up: the
// placeholder shows instead, and the URL is forgotten so a later update with
// the same URL tries again (at most once every RETRY_MS, so a feed repeating
// the same broken URL does not hammer it).
export const RETRY_MS = 3000;

export function createArtSwap({ a, b, ph, onChange = () => {}, now = () => Date.now() }) {
  let shown;              // URL asked for (undefined before the first call, null = placeholder)
  let front = null;       // <img> on show, or null while the placeholder shows
  let back = a;
  let failedUrl = null, failedAt = -Infinity;

  function placeholder() {
    if (front) front.classList.remove("on");
    front = null;
    ph.classList.add("on");
  }

  function set(url) {
    url = url || null;
    if (url === shown) return;
    if (url && url === failedUrl && now() - failedAt < RETRY_MS) {
      // just failed: stay on the placeholder for now, a later update retries
      if (shown !== null) { shown = null; placeholder(); onChange(null); }
      return;
    }
    shown = url;
    onChange(url);
    if (!url) { placeholder(); return; }
    const img = back;
    const mine = () => shown === url && img.getAttribute("src") === url;
    img.classList.remove("on");
    img.onload = () => {
      if (!mine()) return;
      failedUrl = null;
      img.classList.add("on");
      if (front && front !== img) front.classList.remove("on");
      ph.classList.remove("on");
      front = img;
      back = img === a ? b : a;
    };
    img.onerror = () => {
      if (!mine()) return;
      failedUrl = url; failedAt = now();
      img.removeAttribute("src");
      shown = null;
      placeholder();
      onChange(null);
    };
    img.src = url;
    if (img.complete && img.naturalWidth) img.onload();
  }

  return {
    set,
    // the cover URL in use, or null while the placeholder shows (or is due to)
    get url() { return shown || null; },
  };
}
