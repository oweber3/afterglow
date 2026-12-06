// Album-art background for the bubbles view: the cover, enlarged, heavily blurred and
// darkened, drifting and zooming slowly, breathing with the audio level.
// The blur is done once per track on a small canvas (upscaled by CSS, which smooths it
// further); each frame only transform and opacity change.
import { createArtGate } from "./artgate.js";
import { effectPixels } from "../../shared/quality.js";
const CROSS_MS = 600;
const STILL_PHASE = 15000;

export function createBackground(root, { still = false } = {}) {
  const drift = document.createElement("div");
  drift.className = "bg-drift";
  const dim = document.createElement("div");
  dim.className = "bg-dim";
  root.append(drift, dim);

  let key = null;          // what the newest layer shows
  let scale = 1;
  let layers = [];         // [{el, born}] oldest first; born = null while loading
  let phase = still ? STILL_PHASE : 0, speed = 0, level = 0, lum = 0.4;
  let lastTf = "", lastDim = "";

  function paint(canvas, track, img) {
    const ctx = canvas.getContext("2d");
    const cw = canvas.width, ch = canvas.height;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cw, ch);
    const r = Math.min(cw, ch) * 0.075;
    ctx.filter = `blur(${r.toFixed(1)}px)`;
    if (img) {
      const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight) * 1.3;
      const w = img.naturalWidth * s, h = img.naturalHeight * s;
      ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
    } else {
      const p = (track && track.palette && track.palette.length ? track.palette : [track && track.color || "#333"]);
      const g = ctx.createLinearGradient(0, 0, cw, ch);
      g.addColorStop(0, p[0]);
      g.addColorStop(1, p[1] || p[0]);
      ctx.fillStyle = g;
      ctx.fillRect(-r * 2, -r * 2, cw + r * 4, ch + r * 4);
      if (p[2]) {
        const rg = ctx.createRadialGradient(cw * 0.7, ch * 0.3, 0, cw * 0.7, ch * 0.3, Math.max(cw, ch) * 0.6);
        rg.addColorStop(0, p[2] + "99");
        rg.addColorStop(1, p[2] + "00");
        ctx.fillStyle = rg;
        ctx.fillRect(0, 0, cw, ch);
      }
    }
    ctx.filter = "none";
    // how bright the result is (0..1): bright covers get darkened more
    try {
      const d = ctx.getImageData(0, 0, cw, ch).data;
      let sum = 0, n = 0;
      for (let i = 0; i < d.length; i += 16) { sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++; }
      return sum / n / 255;
    } catch { return 0.5; }
  }

  // art loads are tied to the track key: a cover for an earlier track is never painted
  const gate = createArtGate();

  function paintLayer(layer) {
    const { el: canvas, track, img } = layer;
    const W = innerWidth || 1, H = innerHeight || 1;
    const base = 180;
    canvas.width = effectPixels(W >= H ? base : base * W / H, scale);
    canvas.height = effectPixels(W >= H ? base * H / W : base, scale);
    layer.lum = paint(canvas, track, img);
  }

  function addLayer(track, img = null, under = null) {
    const canvas = document.createElement("canvas");
    canvas.className = "bg-layer";
    canvas.style.opacity = "0";
    const layer = { el: canvas, track, img, born: null, lum: 0.4 };
    layers.push(layer);
    drift.appendChild(canvas);
    // a cover that loads while its colour layer is still fading in carries on from the same
    // fade, so the previous song's cover underneath never lingers
    paintLayer(layer);
    const t = performance.now();
    layer.born = under && under.born != null && t - under.born < CROSS_MS ? under.born : t;
    return layer;
  }

  // The new track shows at once as its colours; the cover fades in over them once loaded,
  // and only if that track is still the current one.
  function startTrack(track, k) {
    const ph = addLayer(track, null);
    gate.request(k, track.art_url, (url, img) => addLayer(track, img, ph));
  }

  return {
    frame(now, dt, track, { playing, reduced, level: lvl, beatAgo, effectScale = 1 }) {
      const k = track ? track.id + "|" + (track.art_url || (track.palette || []).join()) : "";
      if (effectScale !== scale) {
        scale = effectScale;
        for (const layer of layers) if (layer.el) paintLayer(layer);
      }
      if (k !== key) {
        key = k;
        if (track) startTrack(track, k);
        else { gate.clear(); layers.push({ el: null, born: now }); }   // fade everything out to black
      }
      // cross-fade: the newest ready layer fades in over the older ones (wall clock)
      let newest = -1;
      for (let i = layers.length - 1; i >= 0; i--) if (layers[i].born != null) { newest = i; break; }
      if (newest >= 0) {
        const L = layers[newest];
        const a = still ? 1 : Math.min(1, (now - L.born) / CROSS_MS);
        if (L.el) L.el.style.opacity = a.toFixed(3);
        else for (let i = 0; i < newest; i++) if (layers[i].el) layers[i].el.style.opacity = (1 - a).toFixed(3);
        if (a >= 1) {   // fully covered: drop the older ones
          for (let i = 0; i < newest; i++) if (layers[i].el) layers[i].el.remove();
          layers = layers.slice(newest);
          if (!layers[0].el) layers = [];
        }
      }

      // drift and zoom on a long loop; eases to a stop when paused
      if (!still && !reduced) {
        speed += ((playing ? 1 : 0) - speed) * Math.min(1, dt / 700);
        phase += dt * speed;
      }
      const T = 2 * Math.PI;
      const x = 2.4 * Math.sin((T * phase) / 47000);
      const y = 1.8 * Math.sin((T * phase) / 61000 + 1.3);
      const z = 1.045 + 0.035 * Math.sin((T * phase) / 53000 + 0.7);
      const tf = `translate3d(${x.toFixed(3)}%,${y.toFixed(3)}%,0) scale(${z.toFixed(4)})`;
      if (tf !== lastTf) { drift.style.transform = tf; lastTf = tf; }

      // breathing: brighter with the smoothed level, a small lift on each beat
      // base darkening: ~50 %, more for bright covers so white text keeps its contrast
      const top = newest >= 0 && layers[newest] ? layers[newest].lum ?? 0.4 : 0.4;
      lum += (top - lum) * Math.min(1, dt / 300);
      let d = 0.42 + 0.34 * lum;
      if (!still && !reduced) {
        level += ((lvl || 0) - level) * Math.min(1, dt / 250);
        const beat = beatAgo < 1500 ? Math.exp(-beatAgo / 300) : 0;
        d -= 0.09 * level + 0.05 * beat;
      }
      const ds = d.toFixed(3);
      if (ds !== lastDim) { dim.style.opacity = ds; lastDim = ds; }
    },
  };
}
