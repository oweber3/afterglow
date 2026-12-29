// Run: node --test tests/test_notifications_states.mjs
// The Notifications view's reduced motion (AG36), at the two levels it lives at:
//   - the feed's own placement (web/views/notifications/feed.js), which is pure; and
//   - the painting (paint.js), run here into a stand-in canvas that records every draw.
// With Reduce Motion an arrival is where it lands at once: no arrival springs, no fades, no blur, no
// scale, no lean. Without it, the same frames travel - which is what makes the difference visible.
// The plan and the feed are pure, so this runs without a browser. Made-up lyrics only.
import assert from "node:assert/strict";
import test from "node:test";

import { buildPlan } from "../web/views/notifications/plan.js";
import { MOTION, buildFeed, presenceOf } from "../web/views/notifications/feed.js";
import { paintFeed, pillPose } from "../web/views/notifications/paint.js";

// A 2D path, as a canvas would take it: the painter builds one for each rounded rect it fills.
class FakePath {
  rect() {} moveTo() {} lineTo() {} arc() {} arcTo() {} ellipse() {} closePath() {}
  bezierCurveTo() {} quadraticCurveTo() {} addPath() {}
}
globalThis.Path2D = globalThis.Path2D || FakePath;

// The same deterministic stand-in for canvas text the other Notifications tests use.
const measure = (text, type) => String(text).length * type.size * 0.55;
const font = (size, weight) => `${weight} ${size}px AfterglowTest`;
const fontFor = (type) => font(type.size, type.weight || 400);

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

const plan = buildPlan(SONG, { measure });
const OPTIONS = { plan, canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08 };

// A canvas context that keeps every call and every value set on it, so a painting can be read back.
function recorder() {
  const ops = [];
  const state = {
    filter: "", globalAlpha: 1, font: "", fillStyle: "", strokeStyle: "", lineWidth: 1,
    textAlign: "left", textBaseline: "alphabetic", globalCompositeOperation: "source-over",
    shadowBlur: 0, shadowColor: "", shadowOffsetY: 0, lineCap: "butt", lineJoin: "miter",
    imageSmoothingEnabled: true, canvas: null, lineDashOffset: 0, direction: "ltr",
  };
  const ctx = new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key !== "string") return undefined;
      return (...args) => {
        ops.push([key, ...args]);
        if (/^create(Linear|Radial|Conic)Gradient$/.test(key)) return { addColorStop() {} };
        if (key === "measureText") return { width: String(args[0] ?? "").length * 8 };
        if (key === "createPattern") return { setTransform() {} };
        return undefined;
      };
    },
    set(target, key, value) {
      ops.push([`set:${String(key)}`, value]);
      target[key] = value;
      return true;
    },
  });
  return { ctx, ops };
}

function paint(feed, { position, motion }) {
  const { ctx, ops } = recorder();
  paintFeed(ctx, feed, {
    position, motion, title: "Paper Lanterns", artist: "The Tidepools", palette: [], font, fontFor,
    white: "#ffffff", pxScale: 1.08, device: null, pictureFor: () => null,
  });
  return ops;
}

// Each word is drawn inside its own save/restore, at the origin of the transform the painter built
// for it: the calls in between are that word's pose.
function wordGroups(ops) {
  const groups = [];
  const saves = [];
  ops.forEach((op, index) => {
    if (op[0] === "save") saves.push(index);
    else if (op[0] === "restore") saves.pop();
    else if (op[0] === "fillText" && op[2] === 0 && op[3] === 0) {
      groups.push({ text: op[1], ops: ops.slice(saves[saves.length - 1], index) });
    }
  });
  return groups;
}

const poseOps = (ops) => ops.filter((op) => ["translate", "scale", "rotate"].includes(op[0]));

// A drawing as plain values a comparison can hold: numbers to six places, and the shapes it filled
// and clipped as their own kind, never by identity.
const drawing = (ops) => ops.map((op) => op.map((value) => {
  if (typeof value === "number") return Number(value.toFixed(6));
  if (value && typeof value === "object") return "shape";
  return value;
}));

// --- the feed: a step, not a spring ----------------------------------------------------------

const positionPlan = (p, position) => p.currentIndex(position);

test("reduced motion: an arrival is in place at once, with no swell, fade or blur", () => {
  // 20 ms after the second line lands: the moving feed is still on its way up, its card still
  // shrinking in and fading up. With Reduce Motion both are already where they end up.
  const moving = buildFeed({ ...OPTIONS, position: 5.02, reduceMotion: false });
  const still = buildFeed({ ...OPTIONS, position: 5.02, reduceMotion: true });
  assert.ok(moving && still);
  const slot = (feed) => feed.slots.at(-1);
  const card = (feed) => slot(feed).cards.at(-1);
  assert.ok(
    moving.blur > 0 || card(moving).alpha < 1 || slot(moving).rect.height < card(moving).rest.height,
    "the moving feed is mid-arrival",
  );
  assert.equal(still.motion, 0, "the motion multiplier is passed through");
  assert.equal(card(still).alpha, 1, "no fade in");
  assert.equal(card(still).blur, 0, "no blur");
  assert.equal(card(still).rect.height, card(still).rest.height, "no swell");
  assert.equal(card(still).rect.y, card(still).rest.y, "no drop into place");
  // Nothing travels between two nearby positions either: the push is zero.
  const next = buildFeed({ ...OPTIONS, position: 5.06, reduceMotion: true });
  assert.ok(Math.abs(slot(next).rect.y - slot(still).rect.y) < 1e-9, "the feed stands still");
  assert.equal(positionPlan(plan, 5.02), positionPlan(plan, 5.06), "both draw the same item");
});

test("reduced motion: the fade-out after the last line is a step, at the same moment", () => {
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

// --- the painting: a word at rest, and a capsule in place -------------------------------------

test("reduced motion: a lyric word is painted where it lands: no spring, fade, blur, scale or lean", () => {
  // 20 ms into the line's first word: without Reduce Motion it is still on its way up, fading in,
  // blurred by the fade and leaning with the wobble.
  const feed = buildFeed({ ...OPTIONS, position: 5.02, reduceMotion: false });
  const moving = wordGroups(paint(feed, { position: 5.02, motion: 1 }));
  const still = wordGroups(paint(feed, { position: 5.02, motion: 0 }));
  assert.ok(moving.length > 0 && still.length === moving.length, "the same words are drawn either way");

  const travels = (group) => group.ops.some((op) => (
    (op[0] === "set:filter" && String(op[1]).includes("blur"))
    || (op[0] === "set:globalAlpha")
    || (op[0] === "scale" && (Math.abs(op[1] - 1) > 1e-9 || Math.abs(op[2] - 1) > 1e-9))
    || (op[0] === "rotate" && Math.abs(op[1]) > 1e-9)
  ));
  assert.ok(moving.some(travels), "without Reduce Motion the word arrives: blur, fade, scale or lean");

  for (const group of still) {
    assert.deepEqual(
      group.ops.filter((op) => op[0] === "set:filter" || op[0] === "set:globalAlpha"),
      [],
      `${group.text}: no fade and no blur`,
    );
    for (const op of group.ops) {
      if (op[0] === "scale") assert.deepEqual([op[1], op[2]], [1, 1], `${group.text}: full size`);
      if (op[0] === "rotate") assert.equal(op[1], 0, `${group.text}: upright`);
    }
  }
});

test("reduced motion: within one word's beat the picture is the same frame; without it, it moves", () => {
  const stills = [5.02, 5.06].map((position) => {
    const feed = buildFeed({ ...OPTIONS, position, reduceMotion: false });
    return wordGroups(paint(feed, { position, motion: 0 })).map((group) => [group.text, poseOps(group.ops)]);
  });
  assert.deepEqual(stills[0], stills[1], "the word does not travel: same pose 40 ms later");

  const movings = [5.02, 5.06].map((position) => {
    const feed = buildFeed({ ...OPTIONS, position, reduceMotion: false });
    return wordGroups(paint(feed, { position, motion: 1 })).map((group) => [group.text, poseOps(group.ops)]);
  });
  assert.notDeepEqual(movings[0], movings[1], "without Reduce Motion it does");
});

test("reduced motion: the listening capsule is in place at full strength at once", () => {
  const early = { age: 0.001, seed: 2.5, top: 640 };     // where the capsule rests in the column
  assert.deepEqual(pillPose(early, 0), { scale: 1, alpha: 1 }, "no spring, no fade");
  const moving = pillPose(early, 1);
  assert.ok(moving.scale < 0.95, `the spring is still on its way: ${moving.scale}`);
  assert.ok(moving.alpha < 0.05, `and the fade too: ${moving.alpha}`);

  // The capsule as the painter draws it: a feed of its own, and nothing else on the canvas. Its age
  // moves, so an arrival that travels paints a different picture a moment later; one that is already
  // in place paints the same picture at any age.
  const capsule = (age) => ({ origin: { x: 0, y: 0 }, scale: 1, slots: [], pill: { ...early, age }, presence: 1, blur: 0, plan });
  const drawn = (age, motion) => paint(capsule(age), { position: 30, motion });

  const stillNow = drawing(drawn(0.001, 0));
  assert.deepEqual(drawing(drawn(0.05, 0)), stillNow, "the capsule is the same picture 50 ms later");
  for (const op of stillNow.filter((entry) => entry[0] === "scale")) {
    assert.deepEqual([op[1], op[2]], [1, 1], "it is drawn at full size, so there is no arrival spring");
  }

  const movingNow = drawn(0.001, 1);
  assert.notDeepEqual(drawing(drawn(0.05, 1)), drawing(movingNow), "without Reduce Motion the capsule springs and fades in");
  assert.ok(movingNow.some((op) => op[0] === "scale" && op[1] < 1), "from a smaller size");
  assert.ok(movingNow.some((op) => op[0] === "set:globalAlpha" && op[1] < 0.2), "and from a faint one");
});
