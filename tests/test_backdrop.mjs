import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  backdropColors, darken, artDim, sceneKey, fieldPose, contrast, relativeLuminance, rgbToHsv, hexToRgb,
  FIELD_VALUE, BASE_VALUE, ART_TARGET, ART_DIM_MIN, ART_DIM_MAX,
  coverDim, coverLum, COVER_TARGET, COVER_DIM_MIN, COVER_DIM_MAX,
} from "../web/shared/backdrop.js";
import { BACKGROUNDS } from "../web/shared/prefs.js";

const HEX = /^#[0-9a-f]{6}$/;
const value = (hex) => rgbToHsv(hexToRgb(hex))[2];
const hue = (hex) => rgbToHsv(hexToRgb(hex))[0];

test("darken: caps brightness, keeps hue, leaves dark colours alone", () => {
  const d = darken("#ff9f1c", 0.3);
  assert.match(d, HEX);
  assert.ok(value(d) <= 0.3 + 1 / 255);
  assert.ok(Math.abs(hue(d) - hue("#ff9f1c")) < 3);
  assert.equal(value(darken("#101010", 0.3)), value("#101010"));
  assert.equal(darken("#000000", 0.3), "#000000");
});

test("backdropColors: three dark fields and a darker base from the palette", () => {
  const { base, fields } = backdropColors({ color: "#8a4fff", palette: ["#8a4fff", "#4b2a99", "#d9b8ff"] });
  assert.equal(fields.length, 3);
  for (const [i, f] of fields.entries()) {
    assert.match(f, HEX);
    assert.ok(value(f) <= FIELD_VALUE[i] + 1 / 255, f);
  }
  assert.match(base, HEX);
  assert.ok(value(base) <= BASE_VALUE + 1 / 255);
  assert.ok(Math.abs(hue(fields[0]) - hue("#8a4fff")) < 3, "keeps the album's hue");
});

test("backdropColors: falls back to color, then grey; skips invalid entries", () => {
  const one = backdropColors({ color: "#2ec4b6", palette: [] });
  assert.equal(one.fields.length, 3);
  assert.ok(Math.abs(hue(one.fields[2]) - hue("#2ec4b6")) < 3);
  for (const t of [null, undefined, {}, { palette: ["red", 5, null] }, { color: "#zzzzzz" }]) {
    const c = backdropColors(t);
    assert.equal(c.fields.length, 3);
    for (const f of c.fields) assert.match(f, HEX);
  }
  const mixed = backdropColors({ palette: ["nope", "#FF0000"] });
  assert.ok(Math.abs(hue(mixed.fields[0]) - 0) < 3 || Math.abs(hue(mixed.fields[0]) - 360) < 3);
});

test("backdropColors: white lyrics keep at least 7:1 contrast and the brightest accent 3:1, for any hue", () => {
  for (let h = 0; h < 360; h += 15) {
    for (const s of [0, 0.5, 1]) {
      // the brightest palette the backend can send: full value
      const c = (hh) => {
        const f = (n) => { const k = (n + hh / 60) % 6; return 1 - s * Math.max(0, Math.min(k, 4 - k, 1)); };
        return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
      };
      const pal = [c(h), c(h + 30), c(h - 30)];
      const { fields, base } = backdropColors({ palette: pal });
      for (const f of [...fields, base]) {
        assert.ok(contrast("#ffffff", f) >= 7, `white on ${f} (${pal})`);
        // an accent-coloured lyric (the palette colour itself) on its own darkened field
        assert.ok(contrast(pal[0], f) >= 3 || relativeLuminance(pal[0]) < 0.2, `${pal[0]} on ${f}`);
      }
    }
  }
});

test("artDim: brings bright pictures down to the target, within limits", () => {
  assert.equal(artDim(0), ART_DIM_MIN);
  assert.equal(artDim(0.1), ART_DIM_MIN);
  assert.equal(artDim(1), ART_DIM_MAX);
  const d = artDim(0.4);
  assert.ok(Math.abs(0.4 * (1 - d) - ART_TARGET) < 1e-9);
  for (const l of [0.2, 0.3, 0.5, 0.7, 0.9, 1]) assert.ok(l * (1 - artDim(l)) <= Math.max(ART_TARGET, 1 - ART_DIM_MAX) + 1e-9);
  for (const bad of [NaN, undefined, "x"]) { const v = artDim(bad); assert.ok(v >= ART_DIM_MIN && v <= ART_DIM_MAX); }
  assert.ok(artDim(0.2) <= artDim(0.5) && artDim(0.5) <= artDim(0.8), "brighter: darker");
});

test("sceneKey: black or no track is empty; a new key on track, art or palette change", () => {
  const t = { id: "a", art_url: "/art/a.jpg", palette: ["#ff0000", "#00ff00", "#0000ff"] };
  assert.equal(sceneKey("black", t), "");
  assert.equal(sceneKey("art", null), "");
  assert.equal(sceneKey("color", null), "");
  assert.equal(sceneKey("bogus", t), "");
  assert.notEqual(sceneKey("art", t), sceneKey("color", t));
  assert.equal(sceneKey("art", t), sceneKey("art", { ...t }));
  assert.notEqual(sceneKey("art", t), sceneKey("art", { ...t, art_url: "/art/b.jpg" }));
  assert.equal(sceneKey("art", t), sceneKey("art", { ...t, palette: ["#111111"] }), "art follows the picture only");
  assert.notEqual(sceneKey("color", t), sceneKey("color", { ...t, palette: ["#00ffff", "#00ff00", "#0000ff"] }));
  assert.equal(sceneKey("color", t), sceneKey("color", { ...t, art_url: "/art/b.jpg" }), "colours follow the palette only");
});

test("sceneKey: cover is its own scene, following the picture like art", () => {
  assert.ok(BACKGROUNDS.includes("cover"));
  const t = { id: "a", art_url: "/art/a.jpg", palette: ["#ff0000", "#00ff00", "#0000ff"] };
  assert.equal(sceneKey("cover", null), "");
  assert.notEqual(sceneKey("cover", t), "");
  assert.notEqual(sceneKey("cover", t), sceneKey("art", t), "switching blurred <-> sharp cross-fades");
  assert.equal(sceneKey("cover", t).split("|")[0], "cover");
  assert.notEqual(sceneKey("cover", t), sceneKey("cover", { ...t, art_url: "/art/b.jpg" }));
  assert.equal(sceneKey("cover", t), sceneKey("cover", { ...t, palette: ["#111111"] }));
});

test("sceneKey: pools is its own scene, following art_url and palette/color", () => {
  assert.ok(BACKGROUNDS.includes("pools"));
  const t = { id: "a", art_url: "/art/a.jpg", palette: ["#ff0000", "#00ff00", "#0000ff"] };
  assert.equal(sceneKey("pools", null), "");
  assert.equal(sceneKey("pools", t).split("|")[0], "pools");
  assert.notEqual(sceneKey("pools", t), sceneKey("color", t));
  assert.notEqual(sceneKey("pools", t), sceneKey("pools", { ...t, art_url: "/art/b.jpg" }));
  assert.notEqual(sceneKey("pools", t), sceneKey("pools", { ...t, palette: ["#112233"] }));
});

test("coverDim: lighter than the blurred art's, darker for brighter covers, within limits", () => {
  assert.equal(coverDim(0), COVER_DIM_MIN);
  assert.equal(coverDim(1), COVER_DIM_MAX);
  assert.ok(COVER_DIM_MAX < 0.7 && COVER_DIM_MIN < ART_DIM_MIN, "the real art still shows");
  const d = coverDim(0.5);
  assert.ok(Math.abs(0.5 * (1 - d) - COVER_TARGET) < 1e-9);
  assert.ok(coverDim(0.3) <= coverDim(0.6) && coverDim(0.6) <= coverDim(0.9));
  for (const l of [0, 0.2, 0.5, 0.8, 1]) assert.ok(coverDim(l) <= artDim(l), `lighter than art at ${l}`);
  for (const bad of [NaN, undefined, "x"]) { const v = coverDim(bad); assert.ok(v >= COVER_DIM_MIN && v <= COVER_DIM_MAX); }
});

test("coverLum: mean brightness, pulled up by bright patches", () => {
  const px = (n, rgb) => Array.from({ length: n }, () => [...rgb, 255]).flat();
  assert.equal(coverLum(new Uint8ClampedArray(px(16, [0, 0, 0]))), 0);
  assert.ok(Math.abs(coverLum(new Uint8ClampedArray(px(16, [255, 255, 255]))) - 1) < 1e-9);
  assert.ok(Math.abs(coverLum(new Uint8ClampedArray(px(16, [128, 128, 128]))) - 128 / 255) < 1e-9);
  // a dark cover with a white patch: brighter than its mean says
  const data = new Uint8ClampedArray([...px(85, [10, 10, 10]), ...px(15, [255, 255, 255])]);
  let mean = 0;
  for (let i = 0; i < data.length; i += 4) mean += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  mean /= data.length / 4;
  assert.ok(coverLum(data) > mean + 0.2);
  assert.equal(coverLum(null), 0.5);
  assert.equal(coverLum([]), 0.5);
});

test("fieldPose: slow, bounded, distinct per field", () => {
  for (let i = 0; i < 3; i++) {
    let prev = fieldPose(i, 0);
    for (let t = 0; t <= 900000; t += 1000 / 30) {
      const p = fieldPose(i, t);
      for (const k of ["x", "y", "s"]) assert.ok(Number.isFinite(p[k]));
      assert.ok(Math.abs(p.x) < 40 && Math.abs(p.y) < 40 && p.s > 0.85 && p.s < 1.15);
      // under 0.4 % of the screen's larger side a second (about 10 px at 2560): barely noticed
      assert.ok(Math.abs(p.x - prev.x) * 30 < 0.4 && Math.abs(p.y - prev.y) * 30 < 0.4);
      prev = p;
    }
  }
  assert.notDeepEqual(fieldPose(0, 1000), fieldPose(1, 1000));
});

// A view that draws its own slow motion in the same frame passes stepped: true and calls step(now):
// one loop, one frame per update. Two loops on two 30 Hz grids fill every frame of a 60 Hz screen.
test("createBackdrop: `stepped` hands the drift to the caller's loop instead of running one of its own", () => {
  const js = readFileSync(new URL("../web/shared/backdrop.js", import.meta.url), "utf8");
  assert.match(js, /export function createBackdrop\(\{ still = false, stepped = false \} = \{\}\)/);
  assert.match(js, /function wantLoop\(\) \{\s*return !stepped && canDrift\(\);/, "no loop of its own when stepped");
  assert.match(js, /function step\(now\) \{\s*if \(!canDrift\(\)\) return;\s*poseFields\(now - t0\);/, "step poses the fields at now");
  assert.match(js, /\n    step,/, "step is part of what createBackdrop returns");
  // the layer's own loop starts and re-arms only through wantLoop(), which is false when stepped
  assert.match(js, /function loop\(now\) \{\s*raf = 0;\s*if \(!wantLoop\(\)\) return;\s*raf = requestAnimationFrame\(loop\);/);
});

test("mountBackdrop: passes `stepped` on, so a view keeps its wiring and steps the drift itself", () => {
  const js = readFileSync(new URL("../web/shared/backdrop.js", import.meta.url), "utf8");
  assert.match(js, /export function mountBackdrop\(ag, view, \{ reduced = \(\) => false, modeFor = null, stepped = false \} = \{\}\)/);
  const body = js.slice(js.indexOf("export function mountBackdrop("));
  assert.match(body, /createBackdrop\(\{ still, stepped \}\)/);
  assert.match(body, /return bd;/, "the layer (with step) goes back to the view");
});
