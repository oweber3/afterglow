// Dragging on the seek bar. A drag belongs to the song it started on: when
// the song changes mid-drag, the caller cancels it, and end() also refuses
// to seek a different song than the one the drag started on.
export function createSeekDrag() {
  let active = false, pointer = -1, frac = 0, trackId = null;
  return {
    get active() { return active; },
    get frac() { return frac; },
    start(pointerId, f, id) { active = true; pointer = pointerId; frac = f; trackId = id; },
    owns(pointerId) { return active && pointerId === pointer; },
    move(pointerId, f) { if (active && pointerId === pointer) frac = f; },
    // Ends the drag. Returns the fraction to seek to, or null when nothing should seek.
    end(commit, currentId) {
      if (!active) return null;
      active = false; pointer = -1;
      return commit && currentId != null && currentId === trackId ? frac : null;
    },
  };
}
