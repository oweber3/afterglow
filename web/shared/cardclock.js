// When a view's "At start" song card counts from (Kinetic, Neon, Ribbon): when a song appears,
// and again when the same song starts over (repeat one, or Previous near the start of a song),
// which keeps its track id. A seek back inside the song does not count.

export const RESTART_NEAR_MS = 3000; // back to within this much of the start...
export const RESTART_JUMP_MS = 3000; // ...from at least this much further on

export function createCardClock() {
  let id = null, since = 0, lastPos = null;
  return {
    // trackId: the song shown; positionMs: where it is; now: the frame time. Returns the time
    // the card counts from.
    at(trackId, positionMs, now) {
      const pos = Number.isFinite(positionMs) ? positionMs : null;
      if (trackId !== id) {
        id = trackId;
        since = now;
      } else if (pos !== null && lastPos !== null && pos < RESTART_NEAR_MS && lastPos - pos >= RESTART_JUMP_MS) {
        since = now;
      }
      if (pos !== null) lastPos = pos;
      return since;
    },
  };
}
