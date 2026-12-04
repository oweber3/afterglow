// Loads a cover for "the current track" only. Every request is tagged with a key (the
// track and its art URL); a load that finishes after a newer request, or after clear(),
// is ignored, so a late cover for an earlier song can never be shown.
// load(url, done) is injectable for tests: done(true) when the image is ready.
export function defaultLoad(url, done) {
  const img = new Image();
  img.onload = () => done(true, img);
  img.onerror = () => done(false, null);
  img.src = url;
}

export function createArtGate(load = defaultLoad) {
  let cur = null;
  let n = 0;
  return {
    // returns false when this key is already the current request (nothing started)
    request(key, url, onReady) {
      if (key === cur) return false;
      cur = key;
      const mine = ++n;
      if (!url) return true;
      load(url, (ok, img) => {
        if (mine === n && ok) onReady(url, img);
      });
      return true;
    },
    clear() { cur = null; n++; },
    get key() { return cur; },
  };
}
