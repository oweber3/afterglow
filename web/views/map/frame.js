// Map: the frame on the canvas, as a key, so a paused song stops painting the city.
// Pure, no DOM (tests/test_map_frame.mjs).
//
// The view's picture is a function of the playback position and of very little else: the city, the
// route, the pins and the banner are all worked out from it. While the song plays the position
// moves every frame, so every frame is painted. While it is paused the position stands still, and
// so does everything else on screen but one thing - the arrival card's clock, which prints the time
// the song will end and changes once a minute. Painting the city (the ground, its blocks, the
// hundreds of street lines) sixty times a second for that is what AG35 reported.
//
// So a frame is painted only when its key changes. The key carries every value the painter reads
// from outside the scene: the song, the position, the minute the clock prints, the options, the
// scale, the layout and how many legs of the walk have had their roads built (the walk is filled in
// a few legs ahead, which changes the route as it does). Nothing in it changes without something on
// screen changing, and a view that missed one would repaint one frame late rather than stay stale.

const r = (n) => Math.round(n * 1000) / 1000;

// {song, position (s), atMs (the wall clock), metric, reduced, scale, layout, width, height, roads}
export function frameKey({ song, position, atMs, metric, reduced, scale, layout, width, height, roads = 0 }) {
  const size = layout && layout.size ? layout.size : { width: 0, height: 0 };
  return [
    song || "",
    r(Number(position) || 0),
    // The arrival card's "arrival" column is the hour and minute the song ends at.
    Math.floor((Number(atMs) || 0) / 60000),
    metric ? "km" : "mi",
    reduced ? "still" : "moving",
    r(Number(scale) || 1),
    layout && layout.fillsDisplay ? "fills" : "window",
    layout && layout.tilted ? "3d" : "flat",
    r(Number(size.width) || 0),
    r(Number(size.height) || 0),
    r(Number(width) || 0),
    r(Number(height) || 0),
    roads,
  ].join("|");
}
