import { formatTime } from "../../shared/controlbar.js";
import { dprOf, effectPixels } from "../../shared/quality.js";
import { createArtSwap } from "../album/artswap.js";

const BARS = 18;

// A fresh `audio` message carries 24 band levels, bass first; the meter has 18
// bars. Each bar reads the middle of its own stretch of bands, interpolating
// between neighbours, so a bass note lifts a group of bars and a cymbal only
// the right end. null when there is no usable spectrum (an older backend), so
// the caller keeps drawing from `level`. Pure: tested without a canvas in
// tests/test_eclipse_spectrum.mjs.
export function resampleSpectrum(spectrum, bars = BARS) {
  if (!Array.isArray(spectrum) || spectrum.length < 2 || !Number.isInteger(bars) || bars < 1) return null;
  if (!spectrum.every((v) => Number.isFinite(v))) return null;
  const last = spectrum.length - 1;
  const values = new Array(bars);
  for (let i = 0; i < bars; i++) {
    // Centres line up: bar 0 reads a little above band 0, the last bar just under the last band.
    const at = Math.min(last, Math.max(0, (i + .5) / bars * spectrum.length - .5));
    const low = Math.floor(at), high = Math.min(last, low + 1);
    const value = spectrum[low] + (spectrum[high] - spectrum[low]) * (at - low);
    values[i] = Math.max(0, Math.min(1, value));
  }
  return values;
}

export function createCover(doc, wake) {
  const get = (id) => doc.getElementById(id);
  const album = get("album");
  const title = get("album-title"), artist = get("album-artist");
  const elapsed = get("album-elapsed"), remaining = get("album-remaining");
  const progress = get("album-progress"), meter = get("album-meter");
  const ctx = meter.getContext("2d");
  const art = createArtSwap({ a: get("album-art-a"), b: get("album-art-b"), ph: get("album-placeholder") });
  let duration = 0, lastElapsed = -1, lastRemaining = -1, lastProgress = -1;
  let audio = 0, audioAt = -Infinity, level = 0, previousFrame = 0;
  let spectrum = null;
  const bars = new Array(BARS).fill(0);  // each bar's own height, 0..1
  let tone, meterDirty = true;
  let wasReduced = false, wasPlaying = false;

  function resize() {
    if (album.hidden || !ctx) return;
    const scale = Math.min(2, dprOf());
    meter.width = effectPixels(meter.clientWidth, scale);
    meter.height = effectPixels(meter.clientHeight, scale);
    meterDirty = true;
    wake();
  }
  new ResizeObserver(resize).observe(meter);

  return {
    setTrack(track) {
      album.hidden = !track;
      title.textContent = track?.title || "";
      artist.textContent = track?.artist || "";
      duration = track?.duration_ms > 0 ? track.duration_ms : 0;
      art.set(track?.art_url);
      lastProgress = lastElapsed = lastRemaining = -1;
    },
    setAccent(accent) {
      tone = accent;
      meterDirty = true;
    },
    resetAudio() {
      audio = level = 0;
      spectrum = null;
      audioAt = -Infinity;
      meterDirty = true;
    },
    setAudio(sample, now) {
      if (!Number.isFinite(sample?.level)) return;
      audio = Math.max(0, Math.min(1, sample.level));
      spectrum = Array.isArray(sample.spectrum) ? sample.spectrum : null;
      audioAt = now;
    },
    draw(now, position, playing, reduced) {
      if (album.hidden) return;
      const fraction = duration ? Math.min(1, position / duration) : 0;
      if (fraction !== lastProgress) progress.value = lastProgress = fraction;
      const played = Math.floor(position / 1000), left = Math.floor(Math.max(0, duration - position) / 1000);
      if (played !== lastElapsed) {
        elapsed.textContent = formatTime(position);
        lastElapsed = played;
      }
      if (left !== lastRemaining) {
        remaining.textContent = duration ? "−" + formatTime(duration - position) : "–:––";
        lastRemaining = left;
      }
      const paint = !reduced || playing || meterDirty || reduced !== wasReduced || playing !== wasPlaying;
      wasReduced = reduced;
      wasPlaying = playing;
      if (!ctx || !paint) return;
      meterDirty = false;
      const dt = Math.min(100, Math.max(0, now - previousFrame));
      previousFrame = now;
      const fresh = now - audioAt < 600;
      const idle = reduced ? .30 : .30 + .10 * Math.sin(now / 1350);
      const target = fresh ? audio : idle;
      level += (target - level) * Math.min(1, dt / (target > level ? 110 : 320));
      // Reduced motion, no fresh audio, or an older backend without `spectrum`:
      // today's level-driven bars.
      const band = !reduced && fresh ? resampleSpectrum(spectrum, BARS) : null;
      const w = meter.width / BARS, h = meter.height;
      ctx.clearRect(0, 0, meter.width, h);
      ctx.fillStyle = tone;
      ctx.globalAlpha = reduced && playing ? .42 + level * .55 : .77;
      for (let i = 0; i < BARS; i++) {
        const envelope = .48 + .23 * Math.sin(i * 1.7) + .15 * Math.cos(i * .74);
        const detail = reduced || fresh ? 1 : .85 + .15 * Math.sin(now / 770 + i * .82);
        const gain = reduced ? .30 : level;
        // Each bar follows its own band, smoothed at the frame rate (fast up,
        // slower down) so 18 bars at 30 fps stay smooth.
        const wanted = band ? band[i] : gain * envelope * detail;
        bars[i] += (wanted - bars[i]) * Math.min(1, dt / (wanted > bars[i] ? 55 : 130));
        const height = h * (.07 + .90 * (band ? bars[i] : wanted));
        ctx.beginPath();
        ctx.roundRect(i * w + .14 * w, h - height, .72 * w, height, w * .12);
        ctx.fill();
      }
    },
  };
}
