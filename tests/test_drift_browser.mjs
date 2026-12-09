// Drift's glow, drawn for real: the glow page in headless Chromium, its WebGL shader and its
// CPU fallback each read back pixel by pixel and compared with the reference in glow.mjs
// (driftField, driftColorTable). electron/overlay/test/drift.test.mjs checks the reference
// itself; this checks that what reaches the screen is that reference: the shader compiles,
// every strip sits where it should (no flips, no offsets), the colours are the right ones,
// blended between the palette table's steps. Chromium comes from the visual tests' own
// Playwright (tests/visual: `npm install`, then `npx playwright install chromium`); where it
// is not installed (a plain CI run) this file skips. Headless only, with the software WebGL
// (SwiftShader), and its own small server on a port the system picks (never 8765).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VISUAL = path.join(ROOT, "tests", "visual");
const WEB = path.join(ROOT, "web");
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html" };

async function loadChromium() {
  let entry = null;
  try {
    entry = createRequire(path.join(VISUAL, "package.json")).resolve("playwright");
  } catch {
    return null;
  }
  const esm = path.join(path.dirname(entry), "index.mjs");
  const mod = await import(pathToFileURL(existsSync(esm) ? esm : entry).href);
  return mod.chromium || mod.default?.chromium || null;
}

const chromium = await loadChromium();
let browser = null;
if (chromium) {
  try {
    browser = await chromium.launch({ headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  } catch {
    browser = null; // Playwright without its Chromium: skip, as without Playwright
  }
}
const SKIP = browser ? false : "Playwright's Chromium is not installed (tests/visual)";

const server = createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(WEB, rel.endsWith("/") ? rel + "index.html" : rel);
  if (!file.startsWith(WEB)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
if (browser) await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
after(async () => {
  await browser?.close();
  if (server.listening) server.close();
});

const PALETTE = ["#e0457b", "#7b2cbf", "#3a86ff"];

// The page at `query`, playing drift for `settleMs`, then held still: the next frame's strips
// are read back (inside that frame, before the compositor takes them) and compared with the
// reference at every `stepX`-th pixel. Returns the worst and mean differences, in /255.
async function compare({ w, h, dpr, border = 6, query = "", stepX = 5 }) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.afterglowOverlay = { onMessage(cb) { window.__send = cb; }, ready() {} };
    const real = performance.now.bind(performance);
    let frozen = null;
    performance.now = () => frozen ?? real();
    window.__freeze = () => { frozen = real(); };
  });
  const port = server.address().port;
  await page.goto(`http://127.0.0.1:${port}/shared/overlay/index.html?style=drift&border=${border}&${query}`);
  await page.evaluate((palette) => window.__send({
    type: "snapshot", connected: true, track: { id: "t", title: "Made Up", palette },
    playback: { playing: true }, settings: { glow_style: "drift" },
  }), PALETTE);
  await page.waitForTimeout(900); // fade in, and travel a little
  const res = await page.evaluate(async ({ palette, border, stepX }) => {
    const g = await import("./glow.mjs");
    window.__freeze();
    window.__glow.frame();
    // A frame callback after the page's own: the WebGL buffers are still the frame's.
    const snaps = await new Promise((done) => requestAnimationFrame(() => {
      const m = {};
      for (const k of ["t", "r", "b", "l"]) {
        const c = document.querySelector(`.de.${k}`);
        const cv = document.createElement("canvas");
        cv.width = c.width; cv.height = c.height;
        const cx = cv.getContext("2d");
        cx.drawImage(c, 0, 0);
        m[k] = { data: cx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, box: c.getBoundingClientRect() };
      }
      done(m);
    }));
    const out = window.__glow.lastOut;
    const p = g.driftPath(innerWidth, innerHeight);
    const offs = g.driftWaveOffsets(out.driftPos, out.driftTimeMs, out.driftPhases);
    const shift = g.driftColorShift(out.driftPos, out.driftTimeMs);
    const line = g.driftColorTable(palette, g.vivid), glow = g.driftColorTable(palette, g.glowTone);
    const colour = (tab, u, c) => {
      const x = (((u - shift) % 1) + 1) % 1 * 256, x0 = Math.min(255, Math.floor(x)), t = x - x0;
      return (tab[x0 * 3 + c] + (tab[((x0 + 1) % 256) * 3 + c] - tab[x0 * 3 + c]) * t) / 255;
    };
    let worstA = 0, worstC = 0, sum = 0, n = 0, lit = 0;
    for (const k of Object.keys(snaps)) {
      const { data, w, h, box } = snaps[k];
      const px = box.width / w, py = box.height / h;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x += stepX) {
          const f = g.driftField(p, box.left + (x + 0.5) * px, box.top + (y + 0.5) * py, offs, border / 6, px);
          const a = 1 - (1 - f.glow) * (1 - f.core);
          const i = (y * w + x) * 4;
          const got = data[i + 3] / 255;
          worstA = Math.max(worstA, Math.abs(got - a));
          sum += Math.abs(got - a); n++;
          if (a < 0.1) continue; // colours of nearly clear pixels are rounding noise
          lit++;
          for (let c = 0; c < 3; c++) {
            const l = colour(line, f.u, c), hot = l + (1 - l) * f.hot;
            const want = 1 - (1 - colour(glow, f.u, c) * f.glow) * (1 - hot * f.core); // premultiplied
            worstC = Math.max(worstC, Math.abs((data[i + c] / 255) * got - want));
          }
        }
      }
    }
    return { worstA: worstA * 255, worstC: worstC * 255, mean: (sum / n) * 255, n, lit,
      sizes: Object.values(snaps).map((s) => `${s.w}x${s.h}`) };
  }, { palette: PALETTE, border, stepX });
  await page.close();
  assert.deepEqual(errors, [], "no page errors");
  return res;
}

test("the WebGL shader draws the reference: same light and colours, every strip, 1x to 2x", { skip: SKIP }, async () => {
  for (const [w, h, dpr, border] of [[1600, 900, 1, 6], [1280, 800, 2, 8], [1366, 768, 1.25, 4]]) {
    const r = await compare({ w, h, dpr, border, query: "drift=gpu" });
    const label = `${w}x${h} at ${dpr}x, border ${border}`;
    assert.equal(r.sizes[0], `${Math.round(w * dpr)}x${Math.round(32 * dpr)}`, `${label}: full-resolution strips`);
    assert.ok(r.lit > 1000, `${label}: the line is lit (${r.lit} lit samples)`);
    assert.ok(r.worstA < 2.5, `${label}: light differs by ${r.worstA.toFixed(2)}/255`);
    assert.ok(r.mean < 0.6, `${label}: mean difference ${r.mean.toFixed(2)}/255`);
    assert.ok(r.worstC < 4, `${label}: colour differs by ${r.worstC.toFixed(2)}/255`);
  }
});

test("without WebGL, the CPU copy draws the same reference at a third of the resolution", { skip: SKIP }, async () => {
  const r = await compare({ w: 1600, h: 900, dpr: 1, query: "drift=cpu", stepX: 1 });
  assert.equal(r.sizes[0], "533x11", "a third of the resolution");
  assert.ok(r.lit > 100, `the line is lit (${r.lit})`);
  // The CPU copy samples u on a 4096-step table and stores straight colour in bytes.
  assert.ok(r.worstA < 3, `light differs by ${r.worstA.toFixed(2)}/255`);
  assert.ok(r.worstC < 4, `colour differs by ${r.worstC.toFixed(2)}/255`);
});
