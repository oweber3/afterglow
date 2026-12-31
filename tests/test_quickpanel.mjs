import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  OPTIONS, VALID, quickOptions, backgroundOption, currentValue, settingsPatch, panelPlacement,
  formatScale, mountQuickPanel, viewQuickOptions, VIEW_OPTIONS, specOption, moreSummary, menuItems,
  anchorClip, menuPlacement, PLACES, OPEN_MS, CLOSE_MS, ACCENT_SWATCHES,
} from "../web/shared/quickpanel.js";
import { FONT_STYLES } from "../web/shared/fonts.js";
import { createOptionStore } from "../web/shared/optionstore.js";
import { AfterglowClient } from "../web/shared/client.js";

const root = new URL("../", import.meta.url);
const config = readFileSync(new URL("afterglow/config.py", root), "utf8");
const values = (o) => o.values.map((v) => v.value);

test("choices match the backend's allowed values", () => {
  assert.deepEqual(values(backgroundOption("kinetic")).sort(), [...VALID.BACKGROUNDS].sort());
  assert.deepEqual(values(backgroundOption("album")).sort(), ["art", "black", "color", "pools"]);
  const label = (o, v) => o.values.find((x) => x.value === v).label;
  assert.equal(label(backgroundOption("lens"), "cover"), "Album art");
  assert.equal(label(backgroundOption("lens"), "art"), "Blurred album art");
  assert.deepEqual(values(OPTIONS.lyrics_font), VALID.LYRICS_FONTS);
  assert.deepEqual(values(OPTIONS.lyrics_align), VALID.LYRICS_ALIGNS);
  assert.deepEqual(values(OPTIONS.bubbles_clock_font), FONT_STYLES);
  assert.deepEqual(values(OPTIONS.bubbles_song_font), FONT_STYLES);
  assert.match(config, /"bubbles_header": \("song", "clock", "both", "none"\)/);
  assert.deepEqual(values(OPTIONS.bubbles_header), ["song", "clock", "both", "none"]);
  // every key the panel can send is one the backend accepts
  const keys = [...Object.keys(OPTIONS), ...["bubbles", "kinetic", "constellation", "ribbon", "neon", "cascade", "album", "lens", "glass"].map((v) => v + "_background")];
  for (const k of keys) assert.ok(config.includes(`"${k}"`), k);
});

test("quickOptions: the view's size, its own options under Look, then the options for all views", () => {
  const g = quickOptions("bubbles", ["background", "bubbles_header", "nope"], ["lyrics_text_scale", "accent_color", "glow_enabled"]);
  assert.deepEqual(g.map((x) => [x.title, x.place]), [["Lyrics", "lyrics"], ["Look", "look"], ["All looks", "all"]]);
  assert.deepEqual(g[0].options.map((o) => o.key), ["lyrics_text_scale"]);
  assert.equal(g[0].options[0].sizeOf, "bubbles");
  assert.deepEqual(g[1].options.map((o) => o.key), ["bubbles_background", "bubbles_header"]);
  assert.deepEqual(g[2].options.map((o) => o.key), ["accent_color"]);
  assert.equal(quickOptions("album", ["background", "motion_artwork"]).length, 1);
});

test("currentValue: setting when valid, else the default", () => {
  const bg = backgroundOption("album");
  assert.equal(currentValue(bg, {}), "color");
  assert.equal(currentValue(backgroundOption("neon"), {}), "black");
  assert.equal(currentValue(bg, { album_background: "art" }), "art");
  assert.equal(currentValue(bg, { album_background: "zebra" }), "color");
  assert.equal(currentValue(OPTIONS.bubbles_place_card, {}), true);
  assert.equal(currentValue(OPTIONS.bubbles_place_card, { bubbles_place_card: false }), false);
  assert.equal(currentValue(OPTIONS.motion_artwork, {}), true, "on by default");
  assert.equal(currentValue(OPTIONS.motion_artwork, { motion_artwork: false }), false, "a saved false stays false");
  assert.equal(currentValue(OPTIONS.motion_artwork, { motion_artwork: "yes" }), true);
  assert.equal(currentValue(OPTIONS.motion_backgrounds, {}), true);
  assert.equal(currentValue(OPTIONS.motion_backgrounds, { motion_backgrounds: false }), false);
  assert.equal(currentValue(OPTIONS.lyrics_text_scale, { lyrics_text_scale: 9 }), 1.5);
  assert.equal(currentValue(OPTIONS.accent_color, { accent_color: "#FF8800" }), "#ff8800");
  assert.equal(currentValue(OPTIONS.accent_color, { accent_color: "red" }), "album");
  assert.equal(currentValue(OPTIONS.bubbles_header, { bubbles_header: "clock" }), "clock");
  assert.equal(currentValue(OPTIONS.bubbles_header, undefined), "song");
});

test("settingsPatch: only allowed values become a set_settings partial", () => {
  assert.deepEqual(settingsPatch(backgroundOption("lens"), "art"), { lens_background: "art" });
  assert.equal(settingsPatch(backgroundOption("lens"), "zebra"), null);
  assert.deepEqual(settingsPatch(OPTIONS.bubbles_place_card, false), { bubbles_place_card: false });
  assert.equal(settingsPatch(OPTIONS.bubbles_place_card, "false"), null);
  assert.deepEqual(settingsPatch(OPTIONS.lyrics_text_scale, "1.2500001"), { lyrics_text_scale: 1.25 });
  assert.deepEqual(settingsPatch(OPTIONS.lyrics_text_scale, 3), { lyrics_text_scale: 1.5 });
  assert.equal(settingsPatch(OPTIONS.lyrics_text_scale, "x"), null);
  // in a view's panel the size is that view's own
  const size = quickOptions("neon", [], ["lyrics_text_scale"])[0].options[0];
  assert.equal(size.sizeOf, "neon");
  assert.equal(size.label, "Size");
  assert.deepEqual(settingsPatch(size, 1.2), { lyrics_text_scale_views: { neon: 1.2 } });
  assert.equal(currentValue(size, { lyrics_text_scale: 1.3, lyrics_text_scale_views: { neon: 0.8 } }), 0.8);
  assert.equal(currentValue(size, { lyrics_text_scale: 1.3, lyrics_text_scale_views: { bubbles: 0.8 } }), 1.3, "no size of its own: the one for every view");
  assert.deepEqual(settingsPatch(OPTIONS.accent_color, "#22D3EE"), { accent_color: "#22d3ee" });
  assert.deepEqual(settingsPatch(OPTIONS.accent_color, "album"), { accent_color: "album" });
  assert.equal(settingsPatch(OPTIONS.accent_color, "#fff"), null);
});

test("panelPlacement: above the anchor, inside the viewport", () => {
  const viewport = { width: 1080, height: 1920 };
  const panel = { width: 400, height: 300 };
  const a = (left, top, w = 40) => ({ left, top, right: left + w, bottom: top + 40 });
  assert.deepEqual(panelPlacement({ anchor: a(500, 1800), panel, viewport, gap: 10 }), { left: 320, bottom: 130, maxHeight: 1778 });
  assert.equal(panelPlacement({ anchor: a(1050, 1800, 30), panel, viewport }).left, 668);
  assert.equal(panelPlacement({ anchor: a(0, 1800, 30), panel, viewport }).left, 12);
  // too tall for the space above: stays above the anchor and scrolls inside
  assert.equal(panelPlacement({ anchor: a(0, 50, 30), panel, viewport }).maxHeight, 26);
  assert.equal(panelPlacement({ anchor: a(0, 10, 30), panel, viewport }).maxHeight, 0);
});

test("panelPlacement: keeps clear of the avoided rects", () => {
  const viewport = { width: 2560, height: 1440 };
  const panel = { width: 500, height: 260 };
  const anchor = { left: 1120, top: 1320, right: 1340, bottom: 1395 };
  const row = { left: 1010, top: 1320, right: 1545, bottom: 1395 };
  const controls = { left: 960, top: 1040, right: 1600, bottom: 1135 };
  // above the anchor would cover the controls: beside the row instead, bottoms aligned
  const p = panelPlacement({ anchor, panel, viewport, row, avoid: [controls], gap: 12 });
  assert.deepEqual(p, { left: 1612, bottom: 45, maxHeight: 1383 });
  // no room beside: above the controls
  const narrow = { width: 1600, height: 1440 };
  const q = panelPlacement({ anchor, panel, viewport: narrow, row: { ...row, left: 300, right: 1500 }, avoid: [controls], gap: 12 });
  assert.equal(q.bottom, 1440 - 1028);
  // beside would run off the bottom of the screen: not used
  const low = { left: 1010, top: 1400, right: 1545, bottom: 1500 };
  const r = panelPlacement({ anchor, panel, viewport, row: low, avoid: [controls], gap: 12 });
  assert.notEqual(r.left, 1612);
  // nothing in the way: plain above the anchor
  assert.equal(panelPlacement({ anchor, panel, viewport, row, avoid: [{ left: 0, top: 0, right: 10, bottom: 10 }], gap: 12 }).bottom, 132);
});

test("formatScale shows a percentage", () => {
  assert.equal(formatScale(1), "100%");
  assert.equal(formatScale(0.75), "75%");
});

test("mountQuickPanel without a DOM is a harmless no-op", () => {
  const p = mountQuickPanel({ on: () => () => {} }, { document: null, window: null });
  assert.equal(p.isOpen(), false);
  p.open(); p.toggle(); p.close(); p.destroy();
});

test("every view mounts the panel and lists its background first when it has one", () => {
  // floating/ is the floating lyrics window's page, not a per-monitor view: no quick panel.
  const views = readdirSync(new URL("web/views/", root)).filter((v) => v !== "floating");
  assert.ok(views.length >= 8);
  for (const v of views) {
    const src = readFileSync(new URL(`web/views/${v}/${v}.js`, root), "utf8");
    assert.match(src, /mountQuickPanel\(ag,/, v);
    assert.match(src, new RegExp(`viewQuickOptions\\("${v}"\\)`), v);
    // Aura, Map, Eclipse and Vinyl draw their own backgrounds.
    if (v === "aura" || v === "map" || v === "eclipse" || v === "vinyl") continue;
    assert.equal(viewQuickOptions(v).find((g) => g.place === "look").options[0].key, `${v}_background`, `${v}: its background first`);
  }
});

test("the shared list (data/viewoptions.json): every view, known keys only", () => {
  assert.deepEqual(Object.keys(VIEW_OPTIONS.views).sort(), readdirSync(new URL("web/views/", root)).filter((v) => v !== "floating").sort());
  const keys = (v) => viewQuickOptions(v).flatMap((g) => g.options.map((o) => o.key));
  for (const [v, d] of Object.entries(VIEW_OPTIONS.views)) {
    assert.equal(keys(v).length, d.own.length + d.lyrics.length, `${v}: no unknown key`);
    for (const o of d.own) assert.ok(!o.help || !/\.$/.test(o.help), `${v} ${o.key}: help without a full stop`);
  }
  for (const [k, s] of Object.entries(VIEW_OPTIONS.options)) assert.ok(s.help && !/\.$/.test(s.help), `${k}: one line of help, no full stop`);
  const listed = Object.values(VIEW_OPTIONS.views).flatMap((d) => d.own.map((o) => o.key)).filter((k) => k in VIEW_OPTIONS.options);
  const live = Object.keys(VIEW_OPTIONS.options).filter((k) => !VIEW_OPTIONS.options[k].retired);
  const retiredKaraoke = Object.keys(VIEW_OPTIONS.views).filter((view) => view !== "vinyl").map((view) => view + "_karaoke");
  assert.deepEqual(listed.sort(), live.sort(), "every look option sits in exactly one view, a retired one in none");
  assert.deepEqual(Object.keys(VIEW_OPTIONS.options).filter((k) => VIEW_OPTIONS.options[k].retired).sort(), ["album_progress", "album_controls", "album_lyrics_size", "bubbles_shape", "bubbles_tail", "bubbles_column", "bubbles_history", "bubbles_ripples", "bubbles_typing", "cascade_size", "cascade_spacing", "constellation_label_size", "constellation_link_brightness", "constellation_drift", "neon_card_frame", "neon_wash", "ribbon_trail", "ribbon_idle", ...retiredKaraoke].sort(),
    "the Album screen's own time bar and buttons gave way to the player bar; the owner cut the rest");
  assert.deepEqual(keys("bubbles"), ["lyrics_text_scale", "bubbles_background", "bubbles_header", "bubbles_theme", "bubbles_bounce", "lyrics_full_line",
    "bubbles_clock_font", "bubbles_song_font", "bubbles_card_style", "bubbles_card_album", "bubbles_place_card", "bubbles_map_moments",
    "bubbles_duet_sides", "bubbles_backing", "bubbles_timestamp", "bubbles_pause_sides",
    "lyrics_font", "accent_color"], "Bubbles keeps its own alignment");
  const album = viewQuickOptions("album").flatMap((g) => g.options);
  assert.deepEqual(album.map((o) => o.key).slice(0, 5), ["lyrics_text_scale", "album_background", "album_layout", "album_colors", "album_glow"]);
  assert.equal(album.find((o) => o.key === "motion_backgrounds").needs, "motion_artwork");
  assert.deepEqual(keys("kinetic").slice(-2), ["lyrics_font", "accent_color"]);
  assert.deepEqual(keys("neon").slice(-3), ["lyrics_font", "lyrics_align", "accent_color"]);
  assert.deepEqual(viewQuickOptions("nope"), []);
  assert.deepEqual(viewQuickOptions("constructor"), []);
});

test("each view's panel: Lyrics, Look, its other groups, then All views", () => {
  const titles = (v) => viewQuickOptions(v).map((g) => g.title);
  assert.deepEqual(titles("album"), ["Lyrics", "Look", "Layout", "Song details", "Lyric lines", "Motion artwork"], "Album follows no shared lyric option but its size");
  assert.deepEqual(titles("bubbles"), ["Lyrics", "Look", "Header and song card", "Place card", "Chat details", "All looks"]);
  assert.deepEqual(titles("ribbon"), ["Lyrics", "Look", "Words", "Song card", "All looks"]);
  assert.deepEqual(titles("constellation"), ["Lyrics", "Look", "Sky and lines", "Song card", "All looks"]);
  assert.deepEqual(titles("neon"), ["Lyrics", "Look", "Tubes and wall", "Song card", "All looks"]);
  assert.deepEqual(titles("cascade"), ["Lyrics", "Look", "Lines", "Song card", "All looks"]);
  assert.deepEqual(titles("kinetic"), ["Lyrics", "Look", "Words", "Song card", "All looks"]);
  assert.deepEqual(titles("lens"), ["Lyrics", "Look", "Song card", "All looks"]);
  assert.deepEqual(titles("aura"), ["Lyrics", "Look", "Colors", "Song card", "All looks"]);
  assert.deepEqual(titles("glass"), ["Lyrics", "Look", "Lyric card", "Song card", "All looks"]);
  assert.deepEqual(titles("map"), ["Lyrics", "Look"], "Map keeps its own Apple Maps colours and type");
  for (const v of Object.keys(VIEW_OPTIONS.views)) {
    const g = viewQuickOptions(v);
    const places = g.map((x) => x.place);
    assert.deepEqual(places, [...places].sort((a, b) => PLACES.indexOf(a) - PLACES.indexOf(b)), `${v}: in panel order`);
    const more = g.filter((x) => x.place === "more").map((x) => x.title);
    assert.equal(new Set(more).size, more.length, `${v}: each group once`);
    assert.ok(g.find((x) => x.place === "lyrics").options.every((o) => o.kind === "range" && o.sizeOf === v), `${v}: the size is the view's own`);
  }
});

test("pinned and grouped: Look holds the background and pinned options, the rest sit in groups", () => {
  const PINS = {
    bubbles: ["bubbles_header", "bubbles_theme", "bubbles_bounce"],
    ribbon: ["ribbon_wave", "ribbon_head", "ribbon_sung"],
    constellation: ["constellation_colors", "constellation_star_shape", "constellation_star_size"],
    neon: ["neon_colours", "neon_glow", "neon_flicker"],
    cascade: ["cascade_theme", "cascade_highlight", "cascade_underline"],
    kinetic: ["kinetic_entrance", "kinetic_colour", "kinetic_glow"],
    album: ["album_layout", "album_colors", "album_glow"],
    lens: ["lens_highlight", "lens_text", "lens_accent_words"],
    aura: ["aura_intensity", "aura_softness", "aura_drift"],
    glass: ["glass_surface", "glass_rotation", "glass_tilt"],
    notifications: ["notifications_background", "notifications_top"],
    liquid: ["liquid_background", "liquid_highlight", "liquid_melt"],
    map: ["map_background", "map_fills_display", "map_tilted"],
    eclipse: ["eclipse_flow"],
    vinyl: [],
  };
  // the shared "Show full line" switch, in the looks that otherwise hide the words still to come
  for (const v of ["bubbles", "cascade", "constellation", "neon", "ribbon", "liquid", "notifications", "eclipse"]) PINS[v].push("lyrics_full_line");
  assert.deepEqual(Object.keys(PINS).sort(), Object.keys(VIEW_OPTIONS.views).sort());
  for (const [v, d] of Object.entries(VIEW_OPTIONS.views)) {
    for (const o of d.own) {
      assert.ok(o.key === "background" || o.pin === true || typeof o.group === "string", `${v} ${o.key}: the background, pinned or in a group`);
      assert.ok(!(o.pin && o.group), `${v} ${o.key}: pinned or grouped, not both`);
    }
    assert.deepEqual(d.own.filter((o) => o.pin).map((o) => o.key), PINS[v], v);
    const look = (viewQuickOptions(v).find((g) => g.place === "look")?.options || []).map((o) => o.key);
    const bg = d.own.some((o) => o.key === "background") ? [`${v}_background`] : [];
    assert.deepEqual(look, [...bg, ...PINS[v]], `${v}: Look`);
    // the groups behind More options keep the list's groups, in its order
    const groups = [...new Set(d.own.filter((o) => o.group).map((o) => o.group))];
    assert.deepEqual(viewQuickOptions(v).filter((g) => g.place === "more").map((g) => g.title), groups, v);
  }
  const bubbles = viewQuickOptions("bubbles");
  assert.deepEqual(bubbles.find((g) => g.title === "Header and song card").options.map((o) => o.key),
    ["bubbles_clock_font", "bubbles_song_font", "bubbles_card_style", "bubbles_card_album"]);
  assert.deepEqual(bubbles.find((g) => g.title === "Place card").options.map((o) => o.key), ["bubbles_place_card", "bubbles_map_moments"]);
  assert.equal(bubbles.find((g) => g.title === "Place card").options[1].needs, "bubbles_place_card");
  assert.deepEqual(bubbles.find((g) => g.place === "all").options.map((o) => o.key), ["lyrics_font", "accent_color"], "Bubbles keeps its own alignment");
  assert.deepEqual(viewQuickOptions("neon").find((g) => g.place === "all").options.map((o) => o.key), ["lyrics_font", "lyrics_align", "accent_color"]);
  assert.deepEqual(bubbles.find((g) => g.title === "Chat details").options.map((o) => o.key),
    ["bubbles_duet_sides", "bubbles_backing", "bubbles_timestamp", "bubbles_pause_sides"]);
  assert.equal(moreSummary(bubbles), "Header and song card, place card, chat details, all looks");
  assert.equal(moreSummary(viewQuickOptions("album")), "Layout, song details, lyric lines, motion artwork");
  assert.equal(moreSummary([]), "");
});

test("dropdowns only: every choice is a menu, on/off a switch; no segmented controls or native selects", () => {
  const src = readFileSync(new URL("web/shared/quickpanel.js", root), "utf8");
  assert.ok(!/ag-qp-seg/.test(src), "no segmented control");
  assert.ok(!/createElement\("select"|el\("select"/.test(src), "no native select");
  assert.ok(!/\bdisplay: "select"/.test(src));
  for (const v of Object.keys(VIEW_OPTIONS.views)) {
    for (const g of viewQuickOptions(v)) {
      for (const o of g.options) {
        assert.ok(["choice", "color", "toggle", "range", "accent"].includes(o.kind), `${v} ${o.key}`);
        assert.equal(o.display, undefined, `${v} ${o.key}: no display variants`);
        if (o.kind === "range") assert.equal(g.place, "lyrics");
        if (o.kind === "accent") assert.equal(g.place, "all");
      }
    }
  }
  // a colour option's menu: its named values, then the swatches by name; a colour from elsewhere as "Your colour"
  const hl = specOption("lens_highlight");
  assert.deepEqual(menuItems(hl, "accent").map((i) => i.label).slice(0, 3), ["Accent", "White", "Coral"]);
  assert.deepEqual(menuItems(hl, "#123456").at(-1), { value: "#123456", label: "Your color" });
  assert.equal(menuItems(hl, "white").length, hl.values.length);
  assert.equal(menuItems(specOption("kinetic_glow"), "soft").length, 3);
});

test("specOption: switches and dropdowns, colours with their named values first; retired options none", () => {
  assert.equal(specOption("nope"), null);
  assert.equal(specOption("toString"), null);
  assert.deepEqual(specOption("neon_outline"), { key: "neon_outline", label: "Unlit tubes", kind: "toggle", default: true });
  assert.equal(specOption("neon_wash"), null, "retired: the panel never shows it");
  assert.equal(specOption("ribbon_trail"), null);
  const glow = specOption("kinetic_glow");
  assert.equal(glow.kind, "choice");
  const hl = specOption("lens_highlight");
  assert.equal(hl.kind, "color");
  assert.deepEqual(hl.named, ["accent", "white"]);
  assert.deepEqual(values(hl).slice(0, 2), ["accent", "white"]);
  assert.ok(!values(hl).includes("#ffffff"), "white once");
  assert.equal(values(hl).length, 9);
  assert.equal(currentValue(hl, {}), "accent");
  assert.equal(currentValue(hl, { lens_highlight: "white" }), "white");
  assert.equal(currentValue(hl, { lens_highlight: "#FF9F1C" }), "#ff9f1c");
  assert.equal(currentValue(hl, { lens_highlight: "pink" }), "accent");
  assert.deepEqual(settingsPatch(hl, "white"), { lens_highlight: "white" });
  assert.deepEqual(settingsPatch(hl, "#22D3EE"), { lens_highlight: "#22d3ee" });
  assert.equal(settingsPatch(hl, "album"), null);
  assert.equal(settingsPatch(hl, "#fff"), null);
  for (const k of Object.keys(VIEW_OPTIONS.options)) {
    const o = specOption(k);
    if (VIEW_OPTIONS.options[k].retired) { assert.equal(o, null, k); continue; }
    assert.equal(currentValue(o, {}), VIEW_OPTIONS.options[k].default, k);
    if (o.kind === "toggle") assert.deepEqual(settingsPatch(o, !o.default), { [k]: !o.default }, k);
    else for (const v of o.values) assert.deepEqual(settingsPatch(o, v.value), { [k]: v.value.toLowerCase() }, k);
  }
});

test("panelPlacement puts the panel under the anchor when the bar sits at the top", () => {
  const viewport = { width: 1920, height: 1080 };
  const anchor = { left: 1500, top: 40, right: 1540, bottom: 80 };
  const panel = { width: 400, height: 500 };
  const r = panelPlacement({ anchor, panel, viewport, gap: 12, below: true });
  assert.equal(r.top, 92);
  assert.equal("bottom" in r, false);
  assert.ok(r.left >= 12 && r.left + 400 <= 1920 - 12);
  assert.equal(r.maxHeight, 1080 - 12 - 92);
  // a panel taller than the room scrolls inside instead of running off the screen
  assert.equal(panelPlacement({ anchor, panel: { width: 400, height: 2000 }, viewport, gap: 12, below: true }).maxHeight, 976);
  // the default stays above the anchor
  assert.ok("bottom" in panelPlacement({ anchor: { left: 900, top: 900, right: 940, bottom: 940 }, panel, viewport, gap: 12 }));
});

// ---- the panel in a small stand-in DOM: enough of it for mountQuickPanel ----

class FakeEl {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, tagName: tag.toUpperCase(), children: [], parentNode: null, attrs: {}, dataset: {}, listeners: {}, hidden: false, className: "", disabled: false, _text: "" });
    const style = {};
    style.setProperty = (k, v) => { style[k] = v; };
    this.style = style;
  }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    const set = (l) => { this.className = [...new Set(l)].join(" "); };
    return {
      add: (...c) => set([...list(), ...c]),
      remove: (...c) => set(list().filter((x) => !c.includes(x))),
      toggle: (c, force) => { const on = force === undefined ? !list().includes(c) : !!force; set(on ? [...list(), c] : list().filter((x) => x !== c)); return on; },
      contains: (c) => list().includes(c),
    };
  }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === "string") { this.children.push({ text: n, parentNode: this }); continue; }
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
  get firstChild() { return this.children[0] || null; }
  set textContent(t) { this.children = []; this._text = String(t); }
  get textContent() { return this._text + this.children.map((c) => (c.text !== undefined ? c.text : c.textContent)).join(""); }
  set innerHTML(h) { this.children = []; this._html = h; }
  insertAdjacentHTML() {}
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); }
  fire(type, props = {}) {
    const e = { type, target: this, currentTarget: this, detail: 0, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
    for (const fn of [...(this.listeners[type] || [])]) fn(e);
    return e;
  }
  click() { return this.fire("click"); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  get isConnected() { return this.ownerDocument.body.contains(this); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  getBoundingClientRect() { return this.rect || { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 }; }
  getClientRects() { return [1]; }
  get offsetWidth() { return 320; }
  get offsetHeight() { return 400; }
  get scrollHeight() { return 200; }
  all() { return [this, ...this.children.filter((c) => c instanceof FakeEl).flatMap((c) => c.all())]; }
  find(pred) { return this.all().filter(pred); }
}
function fakePage({ reduced = false, search = "" } = {}) {
  const doc = Object.assign(new EventTarget(), { activeElement: null });
  let win = null;
  doc.createElement = (t) => new FakeEl(doc, t);
  doc.body = new FakeEl(doc, "body");
  doc.head = new FakeEl(doc, "head");
  doc.getElementById = (id) => [...doc.head.all(), ...doc.body.all()].find((n) => n.id === id) || null;
  doc.activeElement = doc.body;
  const timers = new Map();
  let nextId = 1;
  win = doc.win = {
    innerWidth: 1920, innerHeight: 1080, listeners: {}, animations: [], location: { search },
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
    removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter((f) => f !== fn); },
    fire(type, props) { const e = { type, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...props }; for (const fn of [...(this.listeners[type] || [])]) fn(e); return e; },
    setTimeout(fn) { const id = nextId++; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame() {},
    getComputedStyle: () => ({ opacity: "1", clipPath: "none", fontSize: "16px" }),
    matchMedia: () => ({ matches: reduced }),
    dispatchEvent() {},
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  };
  // every element can animate: the animation is recorded and finishes when told to
  FakeEl.prototype.animate = function (keyframes, timing) {
    const a = { el: this, keyframes, timing, cancelled: false, onfinish: null, cancel() { this.cancelled = true; }, finish() { if (this.onfinish) this.onfinish(); } };
    this.ownerDocument.win.animations.push(a);
    return a;
  };
  return { doc, win, timers, runTimers() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } } };
}
function mountIn(page, view, extra = {}) {
  const ag = new AfterglowClient({ autoConnect: false });
  ag.connected = true;
  const sent = [];
  ag.setSettings = (patch) => { sent.push(patch); return true; };
  const bar = { addButton: () => { const b = page.doc.createElement("button"); page.doc.body.append(b); b.rect = { left: 1700, top: 1000, right: 1740, bottom: 1040 }; return b; } };
  const client = ["kinetic", "neon", "ribbon", "eclipse"].includes(view)
    ? createOptionStore(ag, [], { view }).panelClient : ag;
  const p = mountQuickPanel(client, { document: page.doc, window: page.win, title: "Test", groups: viewQuickOptions(view), bar, ...extra });
  return { ag, p, sent, el: p.panel };
}
const byClass = (root, c) => root.find((n) => n.classList.contains(c));
const labelled = (root, text) => byClass(root, "ag-qp-row").find((r) => r.children[0]?.textContent === text);

test("the panel in a page: Lyrics, Look, More options folded, All settings; no player bar options", () => {
  const page = fakePage();
  const { el, p } = mountIn(page, "bubbles");
  const headings = byClass(el, "ag-qp-heading").map((h) => h.textContent);
  assert.deepEqual(headings, ["Lyrics", "Look", "Header and song card", "Place card", "Chat details", "All looks"]);
  assert.ok(!el.find((n) => /Player bar|Hide after|Position/.test(n._text || "") && n.classList.contains("ag-qp-label")).length, "the bar's own options live in Settings");
  assert.equal(byClass(el, "ag-qp-note")[0].textContent, "Player bar options are in Settings.");
  // folded: the extra groups are inert until More options is pressed
  const wrap = byClass(el, "ag-qp-morewrap")[0];
  const [more, fewer] = byClass(el, "ag-qp-more");
  assert.equal(more.textContent.startsWith("More options"), true);
  assert.equal(fewer.textContent, "Fewer options");
  assert.equal(wrap.children[0].inert, true);
  assert.equal(more.getAttribute("aria-expanded"), "false");
  p.open();
  more.click();
  assert.equal(wrap.classList.contains("open"), true);
  assert.equal(wrap.children[0].inert, false);
  assert.equal(more.getAttribute("aria-expanded"), "true");
  fewer.click();
  assert.equal(wrap.classList.contains("open"), false);
  assert.equal(page.doc.activeElement, more, "Fewer options hands focus back to More options");
  // every choice is a dropdown button, every on/off a switch: no radios but the accent swatches
  const radios = el.find((n) => n.type === "radio");
  assert.ok(radios.every((r) => r.parentNode.parentNode.classList.contains("ag-qp-swatches")));
  assert.equal(byClass(el, "ag-qp-select").length, 8, "background, header, colour, bounce; two fonts and the card; the lyric font");
  assert.equal(el.find((n) => n.tagName === "SELECT").length, 0);
  p.destroy();
});

test("the panel's timing row shows only with a song; the size row is the view's own and double-click resets it", () => {
  const page = fakePage();
  const { ag, el, p, sent } = mountIn(page, "neon");
  p.open();
  const timing = labelled(el, "Timing");
  assert.equal(timing.hidden, true);
  ag._handle({ type: "track", track: { song_key: "paper band\nfolded sky" } });
  assert.equal(timing.hidden, false);
  ag._handle({ type: "track", track: null });
  assert.equal(timing.hidden, true);
  const size = labelled(el, "Size");
  const input = size.find((n) => n.type === "range")[0];
  ag._handle({ type: "settings", lyrics_text_scale: 1.3, lyrics_text_scale_views: { neon: 0.8 } });
  assert.equal(input.value, "0.8");
  input.value = "1.2";
  input.fire("change");
  assert.deepEqual(sent.at(-1), { lyrics_text_scale_views: { neon: 1.2 } });
  // double-click: the view's own size goes (null), it follows the size for every view again
  input.fire("dblclick");
  assert.deepEqual(sent.at(-1), { lyrics_text_scale_views: { neon: null } });
  assert.equal(input.value, "1.3", "shows the size for every view at once");
  assert.deepEqual(settingsPatch(viewQuickOptions("neon")[0].options[0], null), { lyrics_text_scale_views: { neon: null } });
  assert.equal(settingsPatch(OPTIONS.lyrics_text_scale, null), null, "the size for every view has no null");
  p.destroy();
});

test("the accent's \"Your color\" swatch follows the setting, and goes with it", () => {
  const page = fakePage();
  const { ag, el, p } = mountIn(page, "bubbles");
  p.open();
  const row = labelled(el, "Accent");
  const named = ["album", ...ACCENT_SWATCHES.map(([v]) => v)];
  const radios = () => row.find((n) => n.type === "radio");
  const values = () => radios().map((i) => i.value);
  assert.deepEqual(values(), named, "Auto, then the swatches");
  // a colour picked in the settings window: one "Your color" swatch, in that colour
  ag._handle({ type: "settings", accent_color: "#123456" });
  assert.deepEqual(values(), [...named, "#123456"]);
  assert.equal(radios().at(-1).checked, true);
  assert.equal(radios().at(-1).getAttribute("aria-label"), "Your color");
  assert.equal(radios().at(-1).parentNode.children[1].style["--sw"], "#123456");
  // a second custom colour: the swatch takes it, leaving no stale one behind
  ag._handle({ type: "settings", accent_color: "#654321" });
  assert.deepEqual(values(), [...named, "#654321"]);
  assert.equal(radios().at(-1).parentNode.children[1].style["--sw"], "#654321");
  assert.equal(radios().at(-1).checked, true);
  // a named swatch again: "Your color" goes, none of them left lit
  ag._handle({ type: "settings", accent_color: "#ff5a5f" });
  assert.deepEqual(values(), named);
  assert.deepEqual(radios().filter((i) => i.checked).map((i) => i.value), ["#ff5a5f"]);
  // and back to following the album through a custom colour: still none
  ag._handle({ type: "settings", accent_color: "#654321" });
  ag._handle({ type: "settings", accent_color: "album" });
  assert.deepEqual(values(), named);
  assert.deepEqual(radios().filter((i) => i.checked).map((i) => i.value), ["album"]);
  p.destroy();
});

test("a dropdown opens a glass menu: keys move, Esc closes the menu before the panel, a pick sends the setting", () => {
  const page = fakePage();
  const { el, p, sent } = mountIn(page, "kinetic");
  p.open();
  const row = labelled(el, "Glow");
  const btn = byClass(row, "ag-qp-select")[0];
  assert.equal(btn.textContent, "Soft");
  assert.equal(btn.getAttribute("aria-haspopup"), "listbox");
  btn.click();
  const menu = byClass(page.doc.body, "ag-menu")[0];
  assert.ok(menu, "the menu is in the page");
  assert.equal(menu.getAttribute("role"), "listbox");
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  const items = menu.children;
  assert.deepEqual(items.map((i) => i.textContent), ["Off", "Soft", "Strong"]);
  assert.equal(page.doc.activeElement, items[1], "the chosen value has focus");
  assert.ok(page.win.animations.some((a) => a.el === menu && a.keyframes[0].clipPath.startsWith("inset(")), "it grows out of its button");
  menu.fire("keydown", { key: "ArrowDown" });
  assert.equal(page.doc.activeElement, items[2]);
  menu.fire("keydown", { key: "ArrowDown" });
  assert.equal(page.doc.activeElement, items[0], "wraps around");
  menu.fire("keydown", { key: "End" });
  assert.equal(page.doc.activeElement, items[2]);
  menu.fire("keydown", { key: "Home" });
  assert.equal(page.doc.activeElement, items[0]);
  menu.fire("keydown", { key: "ArrowUp" });
  assert.equal(page.doc.activeElement, items[2]);
  // Esc: the menu closes, the panel stays
  page.win.fire("keydown", { key: "Escape" });
  assert.equal(p.isOpen(), true);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(page.doc.activeElement, btn);
  // Tab closes it too
  btn.click();
  byClass(page.doc.body, "ag-menu").at(-1).fire("keydown", { key: "Tab" });
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  // a pick
  btn.click();
  const m2 = byClass(page.doc.body, "ag-menu").at(-1);
  m2.children[2].click();
  assert.deepEqual(sent.at(-1), { kinetic_glow: "strong" });
  assert.equal(btn.textContent, "Strong");
  // the second Esc closes the panel
  page.win.fire("keydown", { key: "Escape" });
  assert.equal(p.isOpen(), false);
  p.destroy();
});

test("open and close: a clip-path window out of the gear, retargeted mid-way, nothing left running when closed", () => {
  const page = fakePage();
  const { el, p } = mountIn(page, "ribbon");
  const gear = p.button;
  assert.ok(gear.classList.contains("ag-qp-gear"), "the gear turns and stays lit while open");
  p.open();
  assert.equal(el.hidden, false);
  assert.ok(el.classList.contains("open") && el.classList.contains("enter"));
  assert.equal(gear.getAttribute("aria-expanded"), "true");
  const opening = page.win.animations.at(-1);
  assert.equal(opening.timing.duration, OPEN_MS);
  assert.equal(OPEN_MS, 560);
  assert.match(opening.keyframes[0].clipPath, /^inset\(.* round 20px\)$/, "starts as the gear's pill");
  assert.match(opening.keyframes.at(-1).clipPath, /^inset\(0px round \d+px\)$/);
  // closing mid-way: the open animation is cancelled and the close starts from where it is
  p.close();
  assert.equal(opening.cancelled, true);
  const closing = page.win.animations.at(-1);
  assert.equal(closing.timing.duration, CLOSE_MS);
  assert.equal(CLOSE_MS, 300);
  assert.equal(closing.keyframes.at(-1).opacity, 0);
  assert.equal(el.hidden, false, "still shrinking");
  closing.finish();
  assert.equal(el.hidden, true, "closed: display none, no layer");
  assert.equal(closing.cancelled, true, "the finished animation is dropped, nothing stays on the panel");
  assert.equal(el.style["will-change"], undefined);
  assert.equal(page.timers.size, 0, "no timer runs while closed");
  p.destroy();
});

test("reduced motion: a plain fade, no clip-path", () => {
  for (const page of [fakePage({ reduced: true }), fakePage()]) {
    const { ag, p } = mountIn(page, "neon");
    ag._handle({ type: "settings", reduced_motion: !page.win.matchMedia().matches });
    p.open();
    const a = page.win.animations.at(-1);
    assert.deepEqual(a.keyframes.map((k) => Object.keys(k).sort()), [["opacity"], ["opacity"]]);
    assert.ok(a.timing.duration <= 200);
    p.close();
    p.destroy();
  }
});

test("anchorClip, menuPlacement: the shapes the panel and its menus grow from", () => {
  assert.equal(anchorClip({ left: 100, top: 100, right: 400, bottom: 600 }, { left: 300, top: 620, right: 340, bottom: 660 }),
    "inset(520px 60px -60px 200px round 20px)");
  const viewport = { width: 1920, height: 1080 };
  const below = menuPlacement({ button: { left: 1500, top: 300, right: 1620, bottom: 330 }, menu: { width: 160, height: 200 }, viewport });
  assert.deepEqual(below, { left: 1460, top: 336, width: 160, maxHeight: 1064, below: true });
  const above = menuPlacement({ button: { left: 1500, top: 950, right: 1620, bottom: 980 }, menu: { width: 100, height: 200 }, viewport });
  assert.equal(above.below, false);
  assert.equal(above.top, 950 - 6 - 200);
  assert.equal(above.width, 120, "never narrower than its button");
  assert.equal(menuPlacement({ button: { left: 0, top: 0, right: 50, bottom: 30 }, menu: { width: 100, height: 50 }, viewport }).left, 8);
});

test("tokens: the panel and the player bar share the liquid glass rim and sheen", () => {
  const tokens = readFileSync(new URL("web/shared/tokens.css", root), "utf8");
  for (const t of ["--ag-glass-rim", "--ag-glass-sheen", "--ag-glass-card", "--ag-glass-card-ring"]) assert.match(tokens, new RegExp(`^\\s*${t}:`, "m"), t);
  const qp = readFileSync(new URL("web/shared/quickpanel.js", root), "utf8");
  const bar = readFileSync(new URL("web/shared/controlbar.js", root), "utf8");
  for (const src of [qp, bar]) {
    assert.match(src, /var\(--ag-glass-sheen\)/);
    assert.match(src, /var\(--ag-floating-bar-ring\), var\(--ag-glass-rim\), var\(--ag-player-bar-shadow\)/);
  }
  for (const [, name] of qp.matchAll(/var\((--ag-[a-z0-9-]+)\)/g)) assert.match(tokens, new RegExp(`^\\s*${name}:`, "m"), name);
  assert.ok(!/will-change/.test(qp), "no permanent compositor layer");
});

test("settings window parity: each view's panel and its Settings page list the same options in the same sections", async () => {
  const { viewGroupsFrom, rowSections } = await import("../electron/settings/renderer/model.mjs");
  const pages = viewGroupsFrom(VIEW_OPTIONS);
  assert.equal(pages.length, Object.keys(VIEW_OPTIONS.views).length);
  for (const page of pages) {
    const panel = viewQuickOptions(page.folder);
    const own = panel.filter((g) => g.place === "look" || g.place === "more");
    // the panel's Look card is the page's untitled first section, its More groups the page's headed ones
    const sections = rowSections(page.rows).filter((s) => s.rows.length);
    assert.deepEqual(sections.map((s) => [s.title || "Look", s.rows.map((r) => r.key)]), own.map((g) => [g.title, g.options.map((o) => o.key)]), page.label);
    // the lyric size: a slider on both, for this view only
    assert.equal(page.textScale, panel.some((g) => g.place === "lyrics"), page.label);
    // the options for all views: the page names them, the panel lists them
    const all = panel.find((g) => g.place === "all")?.options.map((o) => o.key) || [];
    assert.deepEqual(all, page.follows, page.label);
  }
  // the player bar's options left the panel for Settings' Appearance page
  const html = readFileSync(new URL("electron/settings/renderer/index.html", root), "utf8");
  for (const id of ["controlbar-hide", "controlbar-position", "controlbar-size"]) assert.match(html, new RegExp(`id="${id}"`), id);
  const src = readFileSync(new URL("web/shared/quickpanel.js", root), "utf8");
  assert.ok(!/controlbar_(hide|size)|choice\("controlbar_|CONTROLBAR_/.test(src), "the panel has no player bar options (it only reads where the bar sits)");
});

test("the dropdown: a held Esc closes only the menu; a resize closes it; a closing menu is out of reach and goes on teardown", () => {
  const page = fakePage();
  const { el, p } = mountIn(page, "kinetic");
  p.open();
  const btn = byClass(labelled(el, "Glow"), "ag-qp-select")[0];
  btn.click();
  page.win.fire("keydown", { key: "Escape" });
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  const repeat = page.win.fire("keydown", { key: "Escape", repeat: true });
  assert.equal(p.isOpen(), true, "key-repeat does not go on to close the panel");
  assert.equal(repeat.defaultPrevented, true, "and does not reach the view (or full screen)");
  // resize: the menu closes and focus goes back to its button
  btn.click();
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  page.win.fire("resize", {});
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(byClass(page.doc.body, "ag-menu").filter((m) => !m.inert).length, 0, "the resized-away menu is gone at once");
  assert.equal(page.doc.activeElement, btn);
  // a pick: the menu shrinks away, inert and click-through at once
  btn.click();
  const menu = byClass(page.doc.body, "ag-menu").find((m) => !m.inert);
  menu.children[0].click();
  assert.equal(menu.inert, true);
  assert.equal(menu.style.pointerEvents, "none");
  assert.equal(menu.isConnected, true, "still shrinking");
  p.destroy();
  assert.equal(menu.isConnected, false, "teardown removes it");
  // a page that draws no frames: the fallback timer removes it
  const page2 = fakePage();
  const two = mountIn(page2, "kinetic");
  two.p.open();
  const b2 = byClass(labelled(two.el, "Glow"), "ag-qp-select")[0];
  b2.click();
  const m2 = byClass(page2.doc.body, "ag-menu")[0];
  m2.children[1].click();
  assert.equal(m2.isConnected, true);
  page2.runTimers();
  assert.equal(m2.isConnected, false);
  two.p.destroy();
});

test("?motion=reduced: the panel fades, like the views", () => {
  const page = fakePage({ search: "?motion=reduced" });
  const { p } = mountIn(page, "neon");
  p.open();
  assert.deepEqual(page.win.animations.at(-1).keyframes.map((k) => Object.keys(k)), [["opacity"], ["opacity"]]);
  p.destroy();
});


test("only the shared Karaoke switch is shown, and only when available", () => {
  for (const view of Object.keys(VIEW_OPTIONS.views)) {
    const page = fakePage();
    const { ag, p, el, sent } = mountIn(page, view);
    const cmd = [];
    ag._send = (msg) => { cmd.push(msg); return true; };
    p.open();
    ag._handle({ type: "settings", [view + "_karaoke"]: true });
    assert.equal(labelled(el, "Karaoke"), undefined);
    assert.equal(byClass(page.doc.body, "ag-karaoke").length, 0);
    assert.equal(cmd.length, 0);
    ag._handle({ type: "karaoke", available: false, enabled: false, state: "off" });
    assert.equal(labelled(el, "Karaoke"), undefined);
    ag._handle({ type: "karaoke", available: true, enabled: false, state: "off" });
    const row = labelled(el, "Karaoke");
    assert.equal(row.hidden, false, view);
    const input = row.children[1];
    assert.equal(input.checked, false);
    input.checked = true;
    input.fire("change");
    assert.deepEqual(cmd, [{ type: "set_karaoke", enabled: true }]);
    assert.deepEqual(sent, []);
    ag._handle({ type: "karaoke", available: true, enabled: true, state: "on" });
    assert.equal(input.checked, true);
    ag._handle({ type: "karaoke", available: true, enabled: false, state: "error", reason: "Allow Afterglow Karaoke." });
    assert.equal(input.checked, false);
    assert.ok(byClass(el, "ag-qp-note").some((note) => !note.hidden && note.textContent === "Allow Afterglow Karaoke."));
    ag.connected = false;
    ag._emit("status", { connected: false });
    assert.equal(row.hidden, true);
    p.destroy();
  }
});

test("Karaoke offsets the audible lyric clock only while the current song is processed", () => {
  const ag = new AfterglowClient({ autoConnect: false });
  ag._handle({ type: "track", track: { id: "one" } });
  ag._handle({ type: "settings", lyrics_offset_ms: 25 });
  ag._handle({ type: "playback", playing: true, track_id: "one", position_ms: 5000, sampled_at_ms: 1000, rate: 1 });
  assert.equal(ag.livePositionMs(1100), 5125);
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", track_id: "one", delay_ms: 173 });
  assert.equal(ag.positionMs(1100), 5100, "the source clock is untouched");
  assert.equal(ag.audiblePositionMs(1100), 4927);
  assert.equal(ag.livePositionMs(1100), 4952, "adds the offset and subtracts the output delay once");
  ag._handle({ type: "audio", next_beat_ms: 140 });
  assert.equal(ag.audio.next_beat_ms, 140, "the loopback already hears the output");
  ag._handle({ type: "karaoke", available: true, enabled: false, state: "off", delay_ms: 0 });
  assert.equal(ag.livePositionMs(1100), 5125);
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", track_id: "old track", delay_ms: 173 });
  assert.equal(ag.livePositionMs(1100), 5125);
});

test("the wallpaper and looks do not mount the retired lyric caption", () => {
  assert.ok(!readFileSync(new URL("web/views/bubbles/bubbles.js", root), "utf8").includes("mountKaraoke"));
  assert.ok(!readFileSync(new URL("web/shared/quickpanel.js", root), "utf8").includes("mountKaraoke"));
});

test("Show full line is one setting for every look that has it, and separate from Karaoke", () => {
  for (const view of ["cascade", "liquid"]) {
    const page = fakePage();
    const { ag, p, el, sent } = mountIn(page, view);
    p.open();
    const input = labelled(el, "Show full line").children[1];
    assert.equal(input.checked, false, "off unless asked for");
    input.checked = true;
    input.fire("change");
    assert.deepEqual(sent, [{ lyrics_full_line: true }]);
    ag._handle({ type: "karaoke", available: true, enabled: false, state: "off" });
    ag._handle({ type: "settings", lyrics_full_line: true });
    assert.equal(input.checked, true);
    assert.equal(labelled(el, "Karaoke").children[1].checked, false);
    p.destroy();
  }
  const page = fakePage();
  const { p, el } = mountIn(page, "kinetic");
  assert.equal(labelled(el, "Show full line"), undefined, "a word at a time: nothing to show ahead");
  p.destroy();
});

test("Singer volume slider: visibility, attributes, order in card, and Vinyl support", () => {
  for (const view of ["bubbles", "kinetic", "vinyl"]) {
    const page = fakePage();
    const { ag, p, el } = mountIn(page, view);
    p.open();
    ag._handle({ type: "karaoke", available: false, enabled: false, state: "off", singer_level: 40 });
    assert.equal(labelled(el, "Singer volume"), undefined, `${view}: hidden when unavailable`);
    // available but off
    ag._handle({ type: "karaoke", available: true, enabled: false, state: "off", singer_level: 40 });
    const kRow = labelled(el, "Karaoke");
    const sRow = labelled(el, "Singer volume");
    assert.equal(kRow.hidden, false, view);
    assert.equal(sRow.hidden, true, `${view}: hidden when off`);
    // on, but older backend omits singer_level
    ag._handle({ type: "karaoke", available: true, enabled: true, state: "on" });
    assert.equal(sRow.hidden, true, `${view}: hidden when singer_level omitted`);
    // on with singer_level = 40
    ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 40, state_detail: "", reason: "Sample note." });
    assert.equal(sRow.hidden, false, view);
    const input = sRow.find((n) => n.type === "range")[0];
    const out = sRow.find((n) => n.tagName === "OUTPUT")[0];
    assert.equal(input.min, 0);
    assert.equal(input.max, 100);
    assert.equal(input.step, 5);
    assert.equal(input.value, "40");
    assert.equal(out.textContent, "40%");
    assert.equal(input.style["--fill"], "40%");
    assert.equal(input.getAttribute("aria-valuetext"), "40%");
    const desc = "How loud the singer is while Karaoke is on";
    assert.equal(sRow.title, desc);
    assert.equal(input.title, desc);
    assert.equal(input.getAttribute("aria-description"), desc);
    // order in the card: Karaoke switch, Singer volume row, then status note
    const card = kRow.parentNode;
    const note = card.find((n) => n.classList.contains("ag-qp-note"))[0];
    const ki = card.children.indexOf(kRow);
    const si = card.children.indexOf(sRow);
    const ni = card.children.indexOf(note);
    assert.ok(ki >= 0 && si === ki + 1 && ni === si + 1, `${view}: order is switch, slider, note`);
    // singer_level = 0 is valid and visible
    ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 0 });
    assert.equal(sRow.hidden, false);
    assert.equal(input.value, "0");
    assert.equal(out.textContent, "0%");
    assert.equal(input.style["--fill"], "0%");
    // disconnected hides it
    ag.connected = false;
    ag._emit("status", { connected: false });
    assert.equal(sRow.hidden, true);
    p.destroy();
  }
});

test("Singer volume slider: message format, throttling, final value, no jump during drag, server sync, and failed send", () => {
  const page = fakePage();
  const scheduled = [];
  const origSet = page.win.setTimeout.bind(page.win);
  const origClear = page.win.clearTimeout.bind(page.win);
  page.win.setTimeout = (fn, ms) => {
    const id = origSet(fn, ms);
    scheduled.push({ id, fn, ms, cleared: false });
    return id;
  };
  page.win.clearTimeout = (id) => {
    const entry = scheduled.find((t) => t.id === id);
    if (entry) entry.cleared = true;
    return origClear(id);
  };
  const runSingerTimers = () => {
    for (const t of [...scheduled]) {
      if (!t.cleared && t.ms === 50) {
        t.cleared = true;
        origClear(t.id);
        t.fn();
      }
    }
  };
  const { ag, p, el } = mountIn(page, "bubbles");
  const cmd = [];
  ag._send = (msg) => { cmd.push(msg); return true; };
  p.open();
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 70 });
  const sRow = labelled(el, "Singer volume");
  const input = sRow.find((n) => n.type === "range")[0];
  const out = sRow.find((n) => n.tagName === "OUTPUT")[0];

  // drag: first input sends immediately, subsequent inputs within 50 ms throttle window are queued
  input.fire("pointerdown");
  input.value = "40";
  input.fire("input");
  assert.deepEqual(cmd, [{ type: "set_karaoke", singer_level: 40 }]);
  assert.equal("enabled" in cmd[0], false);
  assert.equal(out.textContent, "40%");
  assert.equal(input.style["--fill"], "40%");
  assert.ok(scheduled.some((t) => !t.cleared && t.ms === 50), "uses a 50 ms throttle timer");

  input.value = "35";
  input.fire("input");
  input.value = "30";
  input.fire("input");
  assert.equal(cmd.length, 1, "throttled while dragging");
  assert.equal(out.textContent, "30%");

  // incoming server update during drag must NOT make the thumb jump back
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 70 });
  assert.equal(input.value, "30");
  assert.equal(out.textContent, "30%");

  // throttle timer fires -> sends latest pending value
  runSingerTimers();
  assert.deepEqual(cmd, [
    { type: "set_karaoke", singer_level: 40 },
    { type: "set_karaoke", singer_level: 30 },
  ]);

  // queue another throttled change, then release/change -> final value sent immediately, no duplicate
  input.value = "25";
  input.fire("input");
  assert.equal(cmd.length, 2, "throttled before timer");
  // server update while send is pending must NOT jump back
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 70 });
  assert.equal(input.value, "25");
  input.value = "20";
  input.fire("change");
  assert.deepEqual(cmd.at(-1), { type: "set_karaoke", singer_level: 20 });
  assert.equal(cmd.length, 3);
  runSingerTimers();
  assert.equal(cmd.length, 3, "no stale timer send after change");

  // otherwise follows server changes (another screen changed it)
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 85 });
  assert.equal(input.value, "85");
  assert.equal(out.textContent, "85%");
  assert.equal(input.getAttribute("aria-valuetext"), "85%");

  // failed send returns to the server's level
  ag._send = () => false;
  input.value = "10";
  input.fire("change");
  assert.equal(input.value, "85");
  assert.equal(out.textContent, "85%");
  assert.equal(input.getAttribute("aria-valuetext"), "85%");
  assert.equal(input.style["--fill"], "85%");

  p.destroy();
});

test("Singer volume slider: focus moves sensibly when hidden, and destroy clears pending timer", () => {
  const page = fakePage();
  const { ag, p, el } = mountIn(page, "bubbles");
  const cmd = [];
  ag._send = (msg) => { cmd.push(msg); return true; };
  p.open();
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 50 });
  const kInput = labelled(el, "Karaoke").children[1];
  const sRow = labelled(el, "Singer volume");
  const sInput = sRow.find((n) => n.type === "range")[0];

  // turning Karaoke off while slider is focused moves focus to the Karaoke switch
  sInput.focus();
  ag._handle({ type: "karaoke", available: true, enabled: false, state: "off", singer_level: 50 });
  assert.equal(sRow.hidden, true);
  assert.equal(page.doc.activeElement, kInput);

  // becoming unavailable while slider is focused moves focus to the panel
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 50 });
  sInput.focus();
  ag._handle({ type: "karaoke", available: false, enabled: false, state: "off" });
  assert.equal(sRow.hidden, true);
  assert.equal(page.doc.activeElement, p.panel);

  // destroy clears pending throttle timer so nothing fires afterwards
  ag._handle({ type: "karaoke", available: true, enabled: true, state: "on", singer_level: 50 });
  sInput.fire("pointerdown");
  sInput.value = "40";
  sInput.fire("input");
  sInput.value = "25";
  sInput.fire("input");
  const sentBeforeDestroy = cmd.length;
  p.destroy();
  page.runTimers();
  assert.equal(cmd.length, sentBeforeDestroy);
});
