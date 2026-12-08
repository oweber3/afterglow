// Run: node --test tests/test_notifications_states.mjs
// The Notifications view's lyric states and its reduced-motion behaviour:
//   AG06  no lyrics, loading, an instrumental or nothing playing shows a status line on the canvas's
//         place, and the line shown is the line announced (it used to be announced only).
//   AG36  with Reduce Motion an arrival is in place at once: no arrival springs, no fades.
// The plan and the feed are pure (web/views/notifications/plan.js, feed.js), so this runs without a
// browser; the status line is checked where it is wired, and its wording is tested in
// tests/test_lyric_status.mjs. Made-up lyrics only.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { buildPlan } from "../web/views/notifications/plan.js";
import { MOTION, buildFeed, presenceOf } from "../web/views/notifications/feed.js";

// The same deterministic stand-in for canvas text the other Notifications tests use.
const measure = (text, type) => String(text).length * type.size * 0.55;

// A script as Stanza's own self-check writes one: a start time and the line's words.
function scriptLyrics(script) {
  return script.map(([start, words]) => words.map((text, index) => ({
    text,
    start: start + 0.4 * index,
    end: start + 0.4 * index + 0.35,
  })));
}

const VERSE = ["Paint", "the", "quiet", "harbour,", "every", "lamp", "still", "burning"];
const SONG = scriptLyrics([
  [1, VERSE],
  [5, ["oh"]],
  [9, ["Where", "did", "you", "go?"]],
  [30, ["Hum", "it", "low"]],
]);

const view = () => readFileSync(new URL("../web/views/notifications/notifications.js", import.meta.url), "utf8");
const style = () => readFileSync(new URL("../web/views/notifications/notifications.css", import.meta.url), "utf8");

// --- AG06: the status is visible, not only announced ------------------------------

test("an empty canvas shows the status line, and it is the line that is announced", () => {
  const js = view();
  const css = style();
  // One element, two jobs: it is the live region always, and it is un-clipped while the canvas has
  // nothing to draw (no lyrics, loading, an instrumental, nothing playing).
  assert.match(js, /speak\(nothingText\(\), true\)/, "the empty canvas shows the line");
  assert.match(js, /function nothingText\(\) \{\s+return source\.lines\.length \? GAP : statusLine\(\);/,
    "a gap mid-song shows the dots, no lyric at all shows why");
  assert.match(js, /currentText\.textContent = text/, "and it is the line that is announced");
  assert.match(js, /currentText\.classList\.toggle\("shown", shown\)/, "shown and hidden with it");
  assert.match(js, /speak\(item[\s\S]{0,160}false\)/, "a feed on the canvas takes the line away again");
  // The words are the shared ones: this view keeps no table of its own.
  assert.ok(!/STATUS_TEXT/.test(js), "no wording of its own");
  assert.match(js, /import \{[^}]*statusOf[^}]*\} from "\.\.\/\.\.\/shared\/lyricstatus\.js"/);
  // The stylesheet un-clips it and gives it the band's centre, in tokens.
  const shown = css.slice(css.indexOf("#current-text.shown"));
  assert.ok(shown.length > 0, "the shown state has styles");
  assert.ok(shown.includes("clip-path: none"), "no longer visually hidden");
  assert.ok(shown.includes("var(--ag-white-60)"), "muted text, from the tokens");
  assert.ok(!/#[0-9a-f]{6}\b/i.test(shown), "no hard-coded colour");
});

// --- AG36: reduced motion switches, it does not travel ---------------------------

test("reduced motion: an arrival is in place at once, with no swell, fade or blur", () => {
  const plan = buildPlan(SONG, { measure });
  const options = { plan, canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08 };
  // 20 ms after the second line lands: the moving feed is still on its way up, its card still
  // shrinking in and fading up. With Reduce Motion both are already where they end up.
  const moving = buildFeed({ ...options, position: 5.02, reduceMotion: false });
  const still = buildFeed({ ...options, position: 5.02, reduceMotion: true });
  assert.ok(moving && still);
  const slot = (feed) => feed.slots.at(-1);
  const card = (feed) => slot(feed).cards.at(-1);
  assert.ok(
    moving.blur > 0 || card(moving).alpha < 1 || slot(moving).rect.height < slot(moving).cards.at(-1).rest.height,
    "the moving feed is mid-arrival",
  );
  assert.equal(still.motion, 0, "the motion multiplier is passed through");
  assert.equal(card(still).alpha, 1, "no fade in");
  assert.equal(card(still).blur, 0, "no blur");
  assert.equal(card(still).rect.height, card(still).rest.height, "no swell");
  assert.equal(card(still).rect.y, card(still).rest.y, "no drop into place");
  // Nothing travels between two nearby positions either: the push is zero.
  const next = buildFeed({ ...options, position: 5.06, reduceMotion: true });
  assert.ok(Math.abs(slot(next).rect.y - slot(still).rect.y) < 1e-9, "the feed stands still");
});

test("reduced motion: the fade-out after the last line is a step, at the same moment", () => {
  const plan = buildPlan(SONG, { measure });
  const last = plan.items.length - 1;
  const end = plan.items[last].end;
  assert.equal(presenceOf(plan, last, end + MOTION.lastFadeDelay, true), 1, "there when the fade would begin");
  assert.equal(presenceOf(plan, last, end + MOTION.lastFadeDelay + MOTION.lastFadeLength, true), 0, "gone when it would end");
  // The eased path is untouched, so Reduce Motion is the only difference.
  const fading = presenceOf(plan, last, end + MOTION.lastFadeDelay + MOTION.lastFadeLength / 2, false);
  assert.ok(fading > 0.3 && fading < 0.7, "halfway through the fade without Reduce Motion");
});

test("reduced motion: the long-silence dim is a step too", () => {
  const held = { items: [{ start: 0, end: 10, words: [] }, { start: 60, end: 61, words: [] }] };
  const lands = MOTION.idleDelay + MOTION.idleLength;
  assert.equal(presenceOf(held, 0, 10 + lands - 0.01, true), 1, "still full just before");
  assert.equal(presenceOf(held, 0, 10 + lands, true), 1 - MOTION.idleDim, "dimmed in one step");
  // The eased path ramps between the two, which is what Reduce Motion removes.
  const easing = presenceOf(held, 0, 10 + MOTION.idleDelay + MOTION.idleLength / 2, false);
  assert.ok(easing < 1 && easing > 1 - MOTION.idleDim, "somewhere between, without Reduce Motion");
});
