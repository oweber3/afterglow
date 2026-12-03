// Motion artwork (the backend's optional, unofficial feature): which video
// to play for this window. Pure, no DOM.

const URL_OK = /^\/motion\/[\w.-]+\.mp4$/;

/**
 * pickMotion(track.motion, innerWidth, innerHeight)
 *   -> { url, variant: "square" | "tall" } or null when there is none.
 * Tall (3:4) on a window taller than wide when there is one, else square;
 * otherwise whichever exists. Only plain /motion/<file>.mp4 paths are used.
 */
export function pickMotion(motion, width, height) {
  if (!motion || typeof motion !== "object") return null;
  const square = typeof motion.square === "string" && URL_OK.test(motion.square) ? motion.square : null;
  const tall = typeof motion.tall === "string" && URL_OK.test(motion.tall) ? motion.tall : null;
  if (tall && height > width) return { url: tall, variant: "tall" };
  if (square) return { url: square, variant: "square" };
  if (tall) return { url: tall, variant: "tall" };
  return null;
}
