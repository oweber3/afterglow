export const SPRING = "cubic-bezier(.16, 1, .3, 1)";
export const ROW_STAGGER_MS = 24;
export const ROW_STAGGER_MAX = 12;

// Keep the last known app preference while the feed is disconnected. Both this
// controller and the stylesheet take their cue from the same live preference.
export function createSettingsMotion(system, applyReduced) {
  let appReduced = false;
  let reduced;
  const moving = new Set();

  function sync() {
    const next = appReduced || Boolean(system && system.matches);
    if (next === reduced) return;
    reduced = next;
    applyReduced(reduced);
    if (reduced) {
      for (const animation of moving) {
        try { animation.finish(); } catch { /* ignore */ }
      }
      moving.clear();
    }
  }

  system?.addEventListener("change", sync);
  sync();

  return {
    get reduced() { return reduced; },
    setSettings(settings) {
      if (!settings) return;
      appReduced = settings.reduced_motion === true;
      sync();
    },
    animate(el, frames, duration, { delay = 0, easing = SPRING, fill = "both" } = {}) {
      if (!el || typeof el.animate !== "function") return null;
      const animation = reduced
        ? el.animate(
          frames.map(({ opacity }) => (opacity !== undefined ? { opacity } : {})),
          { duration: Math.min(duration, 150), delay: 0, easing: "ease", fill },
        )
        : el.animate(frames, { duration, delay, easing, fill });
      if (!reduced && frames.some((frame) => frame.transform || frame.clipPath || frame.filter)) {
        moving.add(animation);
        animation.addEventListener?.("finish", () => moving.delete(animation), { once: true });
        animation.addEventListener?.("cancel", () => moving.delete(animation), { once: true });
      }
      return animation;
    },
    stagger(els, { duration = 360, step = ROW_STAGGER_MS, offset = 0, y = 8, maxIndex = ROW_STAGGER_MAX } = {}) {
      const list = [...els].filter(Boolean);
      return list.map((el, i) => {
        if (typeof el.getAnimations === "function") {
          for (const a of el.getAnimations()) a.cancel();
        }
        return this.animate(
          el,
          [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "translateY(0)" }],
          duration,
          { delay: offset + Math.min(i, maxIndex) * step, fill: "backwards" },
        );
      }).filter(Boolean);
    },
  };
}
