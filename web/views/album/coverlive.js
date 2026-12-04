// The normal (small) cover plays the album's motion artwork when it has one. Unofficial, optional
// (README "Motion artwork"); only plain /motion/<file>.mp4 paths from track.motion are played.
//
// A muted looping <video> sits over the still cover (artswap.js keeps the still under it): it
// fades in once its first frame is there, and any error removes it again, so the still is what
// shows on every failure (and the URL is not retried by this page). Paused while the page is
// hidden, the song is paused, or the expanded cover is up (that one plays its own copy).
// Never played under reduced motion, ?still=1 or with the switch off.
//
// No DOM lookups: the host element and a video factory are passed in (tests use stand-ins).

import { chooseArt } from "./motionart.js";

// The video URL the small cover should play, or null. i: { track, settings, reduced, still,
// width, height, failed (a Set of URLs that errored) }.
export function coverVideoUrl(i) {
  const t = i && i.track;
  if (!t || i.still || i.reduced) return null;
  if (i.settings && i.settings.motion_artwork === false) return null;
  const c = chooseArt(t.motion, 1, 1); // the cover is square, so never the tall video
  return c.url && !(i.failed && i.failed.has(c.url)) ? c.url : null;
}

export function newCoverVideo(doc = document) {
  const video = doc.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("muted", "");
  video.setAttribute("playsinline", "");
  video.disablePictureInPicture = true;
  video.draggable = false;
  return video;
}

export function createCoverLive({ host, makeVideo = newCoverVideo, free = defaultFree }) {
  const failed = new Set();
  let cur = null;   // { url, trackId, video, ready }

  function drop() {
    if (!cur) return;
    const old = cur;
    cur = null;
    free(old.video);
  }
  // i: coverVideoUrl's input plus trackId, running (play now?)
  function sync(i) {
    const want = coverVideoUrl({ ...i, failed });
    if (!want) { drop(); return; }
    if (cur && cur.url === want && cur.trackId === i.trackId) { playState(i.running); return; }
    drop();
    const video = makeVideo();
    video.className = "live";
    const me = { url: want, trackId: i.trackId, video, ready: false };
    cur = me;
    video.addEventListener("loadeddata", () => {      // a frame to show: fade in over the still
      if (cur !== me || me.ready) return;
      me.ready = true;
      video.classList.add("on");
      playState(me.running);
    });
    video.addEventListener("error", () => {           // back to the still, for good on this page
      failed.add(want);
      if (cur === me) drop();
    });
    me.running = !!i.running;
    host.appendChild(video);
    video.src = want;
  }
  function playState(running) {
    if (!cur) return;
    cur.running = !!running;
    if (!cur.ready) return;
    if (running) { const p = cur.video.play(); if (p && p.catch) p.catch(() => {}); }
    else cur.video.pause();
  }
  return {
    sync,
    get video() { return cur ? cur.video : null; },
    get shown() { return !!(cur && cur.ready); },
    get failed() { return failed; },
  };
}

function defaultFree(video) {
  try { video.pause(); } catch { /* ignore */ }
  video.removeAttribute("src");
  try { video.load(); } catch { /* ignore */ }  // frees the decoder
  video.remove();
}
