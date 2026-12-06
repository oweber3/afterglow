const SPRING = "cubic-bezier(.16, 1, .3, 1)";

// Keep the last known app preference while the feed is disconnected. Both this
// controller and the stylesheet take their cue from the same live preference.
export function createHomeMotion(system, applyReduced) {
  let appReduced = false;
  let reduced;
  const moving = new Set();

  function sync() {
    const next = appReduced || system.matches;
    if (next === reduced) return;
    reduced = next;
    applyReduced(reduced);
    if (reduced) {
      for (const animation of moving) animation.finish();
      moving.clear();
    }
  }

  system.addEventListener("change", sync);
  sync();
  return {
    get reduced() { return reduced; },
    setSettings(settings) {
      if (!settings) return;
      appReduced = settings.reduced_motion === true;
      sync();
    },
    animate(el, frames, duration, { delay = 0, easing = SPRING, fill = "both" } = {}) {
      const animation = reduced
        ? el.animate(frames.map(({ opacity }) => ({ opacity })), {
          duration: Math.min(duration, 150), delay: 0, easing: "ease", fill,
        })
        : el.animate(frames, { duration, delay, easing, fill });
      if (!reduced && frames.some((frame) => frame.transform || frame.clipPath || frame.filter)) {
        moving.add(animation);
        animation.addEventListener("finish", () => moving.delete(animation), { once: true });
        animation.addEventListener("cancel", () => moving.delete(animation), { once: true });
      }
      return animation;
    },
  };
}
