// The demo song: a made-up song with original lyrics, used by demo mode (demo.js) so a view can
// play with no backend and no music, e.g. as a live preview in the settings window.
// Pure data and pure functions, no DOM: tests import it in Node.
//
// Lines are [start ms, text]; "" is an instrumental gap. Word timing is worked out here from the
// text (weighted by word length), so the lyrics message carries real `words` like a word-synced song.
// The lyrics touch a few things the views react to: a named place (Bubbles' place card), leaving,
// roads and the sea (Bubbles' journey maps), a long line and a short one.
// Line "" would be an instrumental gap; the demo has none (see DEMO_LINES).

export const DEMO_TRACK_ID = "demo00000001";

// No instrumental gaps and no ending: a preview always shows words (Lens, for one, shows the
// song's title card in a gap, which in a preview looks like a flash).
export const DEMO_LINES = Object.freeze([
  [1200, "Streetlights hum along the harbour wall"],
  [5600, "You count the boats that never sail"],
  [9800, "We said we'd leave this town by spring"],
  [14200, "Take the coast road down to Lisbon"],
  [18600, "Windows open, salt on the radio"],
  [23000, "Paper lanterns drifting on the water"],
  [27400, "Every light a promise that we keep"],
  [31800, "Hold on, the night is nearly over"],
  [36000, "Sing it low"],
  [38400, "Sing it slow"],
  [40800, "We'll find our way back home again"],
]);

export const DEMO_DURATION_MS = 45600;

// The song's look: a calm sunset cover (an SVG drawn for Afterglow) and its colours.
export const DEMO_TRACK = Object.freeze({
  id: DEMO_TRACK_ID,
  title: "Harbour Lights",
  artist: "Afterglow demo",
  album: "Preview",
  duration_ms: DEMO_DURATION_MS,
  art_url: "/shared/data/demo-art.svg",
  color: "#f08a5d",
  palette: Object.freeze(["#f08a5d", "#6a4fc2", "#f6c177"]),
  source_app: "Afterglow demo",
});

// Split [start, end] across the words, weighted by length (+2 so short words still get time).
export function wordTimes(text, start, end) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const weights = words.map((w) => w.length + 2);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, end - start);
  const out = [];
  let t = start;
  words.forEach((w, i) => {
    const next = i === words.length - 1 ? end : Math.round(t + (span * weights[i]) / total);
    out.push({ text: w, start_ms: Math.round(t), end_ms: next });
    t = next;
  });
  return out;
}

// The `lyrics` message body (message format v1) for DEMO_LINES: each sung line ends a little
// before the next starts (sung_end_ms), and carries its words.
export function demoLyrics(lines = DEMO_LINES, duration = DEMO_DURATION_MS, trackId = DEMO_TRACK_ID) {
  const out = lines.map(([start, text], i) => {
    const end = i + 1 < lines.length ? lines[i + 1][0] : duration;
    if (!text) return { start_ms: start, end_ms: end, text: "" };
    const sungEnd = Math.max(start + 400, end - Math.min(900, Math.round((end - start) * 0.18)));
    return { start_ms: start, end_ms: end, text, sung_end_ms: sungEnd, words: wordTimes(text, start, sungEnd) };
  });
  return { track_id: trackId, status: "synced", word_synced: true, source: "demo", lines: out, plain: null };
}
