export const VIEWPORTS = {
  landscape: { width: 2560, height: 1440 },
  portrait: { width: 1080, height: 1920 },
};

// Mock tracks (made-up): 0 Paper Lanterns, 1 Neon Weather, 2 Slow Cartography.
// Track 0: intro until 6 s, line 6-10.5 s, gap line at 24 s, Lisbon line 27-32 s.
export const SCENARIOS = {
  "instrumental-intro": { track: 0, position_ms: 3000 },
  "mid-line": { track: 0, position_ms: 12500 },
  "gap": { track: 0, position_ms: 25500 },
  "place-line": { track: 0, position_ms: 29000 },
  "track-change": { track: 1, position_ms: 15000 }, // played after track 0 was shown
  "status-loading": { track: 0, position_ms: 12500, lyrics_status: "loading" },
  "status-plain": { track: 0, position_ms: 12500, lyrics_status: "plain" },
  "status-instrumental": { track: 0, position_ms: 12500, lyrics_status: "instrumental" },
  "status-not-found": { track: 0, position_ms: 12500, lyrics_status: "not_found" },
  "nothing-playing": { track: null },
  // positions filled in at run time (see loadMotionPoints)
  "motion-word-60": { track: 0 },
  "motion-word-150": { track: 0 },
  "motion-line-80": { track: 0 },
};
