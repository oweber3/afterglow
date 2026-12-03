import { test } from "node:test";
import assert from "node:assert/strict";
import { splitTitle } from "../web/views/album/title.js";

const A = "Odd Lanterns";
const split = (title, artist = A) => splitTitle(title, artist);
const is = (title, want, artist = A) =>
  assert.deepEqual(split(title, artist), { title: want[0], artist, featured: want[1] });

test("each credit form", () => {
  is("Glass Rivers (feat. Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers [feat. Mara Vell]", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (featuring Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (with Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers [with Mara Vell]", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (ft. Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (feat Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers ft. Mara Vell", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers feat. Mara Vell", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers featuring Mara Vell", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers - feat. Mara Vell", ["Glass Rivers", "Mara Vell"]);
});

test("case variations", () => {
  is("Glass Rivers (FEAT. Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (Ft. Mara Vell)", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers [With Mara Vell]", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers FEAT. Mara Vell", ["Glass Rivers", "Mara Vell"]);
  is("Glass Rivers (Featuring Mara Vell)", ["Glass Rivers", "Mara Vell"]);
});

test("several credits", () => {
  is("Paper Moons (feat. Ash Corin & Tilly Fen)", ["Paper Moons", "Ash Corin & Tilly Fen"]);
  is("Paper Moons (feat. Ash Corin, Tilly Fen and Bo Ray)", ["Paper Moons", "Ash Corin, Tilly Fen and Bo Ray"]);
  is("Paper Moons (with Ash Corin) [feat. Tilly Fen]", ["Paper Moons", "Tilly Fen, Ash Corin"]);
});

test("no credit", () => {
  is("Glass Rivers", ["Glass Rivers", ""]);
  is("Left Behind the Gift Shop", ["Left Behind the Gift Shop", ""]);
  is("A Feat of Small Hands", ["A Feat of Small Hands", ""]);
  is("Soft (Swift Remix)", ["Soft (Swift Remix)", ""]);
});

test("other brackets stay", () => {
  is("Glass Rivers (Live)", ["Glass Rivers (Live)", ""]);
  is("Glass Rivers (Remastered 2011)", ["Glass Rivers (Remastered 2011)", ""]);
  is("Glass Rivers (Live) (feat. Mara Vell)", ["Glass Rivers (Live)", "Mara Vell"]);
  is("Glass Rivers (feat. Mara Vell) [Remastered 2011]", ["Glass Rivers [Remastered 2011]", "Mara Vell"]);
  is("Glass Rivers (Night Mix feat. Mara Vell)", ["Glass Rivers (Night Mix)", "Mara Vell"]);
  is("Glass Rivers (Live with the Harbor Choir)", ["Glass Rivers (Live with the Harbor Choir)", ""]);
});

test("credit already on the artist line is not repeated", () => {
  is("Glass Rivers (feat. Mara Vell)", ["Glass Rivers", ""], "Odd Lanterns & Mara Vell");
  is("Glass Rivers (feat. mara vell)", ["Glass Rivers", ""], "Odd Lanterns, Mara Vell");
  is("Paper Moons (feat. Ash Corin & Tilly Fen)", ["Paper Moons", "Tilly Fen"], "Odd Lanterns & Ash Corin");
  // a name only partly matching a word on the artist line still shows
  is("Glass Rivers (feat. Mara)", ["Glass Rivers", "Mara"], "Maranta");
});

test("empty, null and odd input", () => {
  assert.deepEqual(splitTitle("", A), { title: "", artist: A, featured: "" });
  assert.deepEqual(splitTitle(null, null), { title: "", artist: "", featured: "" });
  assert.deepEqual(splitTitle(undefined, A), { title: "", artist: A, featured: "" });
  // nothing left but the credit: keep the title as it is
  assert.deepEqual(splitTitle("(feat. Mara Vell)", A), { title: "(feat. Mara Vell)", artist: A, featured: "" });
  // no artist: the credit still comes out
  assert.deepEqual(splitTitle("Glass Rivers (feat. Mara Vell)", ""), { title: "Glass Rivers", artist: "", featured: "Mara Vell" });
});
