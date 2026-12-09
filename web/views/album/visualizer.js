import { resampleSpectrum } from "../../shared/spectrum.js";

const BANDS = 24;

export function createVisualizer(chart) {
  chart.style.setProperty("--band-count", BANDS);
  const bars = Array.from({ length: BANDS }, (_, i) => {
    const el = chart.ownerDocument.createElement("span");
    el.className = "album-band";
    chart.appendChild(el);
    return { el, level: 0, height: "", envelope: .68 + .20 * Math.cos(i * .52) + .12 * Math.sin(i * 1.27) };
  });
  let previousSample = null, bands = null, level = 0;

  return function draw(sample, dt, still) {
    if (sample !== previousSample) {
      previousSample = sample;
      bands = resampleSpectrum(sample?.spectrum, BANDS);
      level = Number.isFinite(sample?.level) ? Math.min(1, Math.max(0, sample.level)) : 0;
    }
    const rise = 1 - Math.exp(-dt / 45);
    const fall = 1 - Math.exp(-dt / 115);
    for (const [i, bar] of bars.entries()) {
      const target = still ? .23 * bar.envelope : (bands?.[i] ?? level * bar.envelope);
      bar.level = still ? target : bar.level + (target - bar.level) * (target > bar.level ? rise : fall);
      const height = `${Math.round(4 + 88 * bar.level)}%`;
      if (height === bar.height) continue;
      bar.el.style.setProperty("--band-height", height);
      bar.height = height;
    }
  };
}
