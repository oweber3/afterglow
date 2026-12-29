// A look's page and the Content-Security-Policy it is served with (AG82), as a
// browser sees it: every look must load with nothing blocked, the desktop app's
// own window (a file:// page) must still be able to show a look inside a frame,
// and a page on another origin must not be able to.
//
// The policy comes from the real backend (afterglow/server.py), started from
// .venv on a port the system picks (never 8765, which belongs to the app), and
// the browser from the visual tests' own Playwright (tests/visual: `npm
// install`, then `npx playwright install chromium`). Where either is missing
// (a plain CI run) this file skips and the Python tests in
// tests/test_server_csp.py still cover the header itself.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const WEB = path.join(ROOT, "web");
const VISUAL = path.join(ROOT, "tests", "visual");

const looks = readdirSync(path.join(WEB, "views"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(path.join(WEB, "views", entry.name, "index.html")))
  .map((entry) => entry.name)
  .sort();

function venvPython() {
  return [path.join(ROOT, ".venv", "Scripts", "python.exe"), path.join(ROOT, ".venv", "bin", "python")]
    .find((candidate) => existsSync(candidate)) || null;
}

// Playwright, as the visual tests install it. Its `index.mjs` gives the named exports cleanly.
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

// A port nobody is using: the backend listens on it, never on 8765.
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startBackend(python, port) {
  const dir = mkdtempSync(path.join(tmpdir(), "afterglow-csp-"));
  const config = path.join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ audio_enabled: false }));
  // Exercise the real static and socket routes without a player, discovery,
  // system audio, online lookups or access to the installed app's settings.
  const server = `
import sys, uvicorn
from pathlib import Path
from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.server import Hub, create_app
config = Path(sys.argv[1])
port = int(sys.argv[2])
hub = Hub()
engine = Engine(Config(config), hub.broadcast, cache_dir=config.parent / "cache")
app = create_app(engine, hub, "127.0.0.1", port)
uvicorn.run(app, host="127.0.0.1", port=port, lifespan="off")
`;
  const child = spawn(python, ["-c", server, config, String(port)], {
    cwd: ROOT, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });

  const started = Date.now();
  while (Date.now() - started < 60_000) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok && (await response.json()).app === "afterglow") return { child, config, log: () => log };
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  child.kill();
  return { child: null, log: () => log };
}

// The desktop app's settings window and home screen: a file:// page with the look
// in a frame, sandboxed as electron/settings/renderer/settings.mjs does it.
function embedderPage(url) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>preview</title></head>
<body style="margin:0">
<iframe src="${url}" width="640" height="400" title="preview"
        sandbox="allow-scripts allow-same-origin" allow=""></iframe>
</body></html>`;
}

async function startEmbedder(url) {
  const html = embedderPage(url);
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

async function start() {
  const python = venvPython();
  if (!python) return { skip: "no .venv (the real backend it starts lives there)" };
  const chromium = await loadChromium();
  if (!chromium) return { skip: "Playwright is not installed in tests/visual (npm install there)" };

  const port = await freePort();
  const backend = await startBackend(python, port);
  if (!backend.child) {
    return { skip: false, failure: `the backend did not come up on port ${port}:\n${backend.log().slice(-800)}` };
  }
  const base = `http://127.0.0.1:${port}`;

  let browser = null;
  try {
    browser = await chromium.launch();
  } catch (error) {
    backend.child.kill();
    return { skip: `Playwright's Chromium is not installed (npx playwright install chromium): ${String(error.message).split("\n")[0]}` };
  }

  return {
    skip: false,
    base,
    browser,
    async page() {
      return browser.newPage();
    },
    async close() {
      await browser.close();
      backend.child.kill();
    },
  };
}

const env = await start();
after(async () => { if (env.close) await env.close(); });
if (env.skip) {
  console.warn(`test_view_csp.mjs: the browser tests did not run.\n  ${env.skip}\n` +
    "  To run them: cd tests/visual && npm install && npx playwright install chromium");
}
if (env.failure) {
  // Not a skip: the backend is what serves the policy, and it did not start.
  test("the backend serves the views", () => assert.fail(env.failure));
}

// MARK: The header, from the running server

test("every look's page is served with the policy", { skip: env.skip }, async () => {
  for (const look of looks) {
    const response = await fetch(`${env.base}/views/${look}/`);
    assert.equal(response.status, 200, look);
    const policy = response.headers.get("content-security-policy");
    assert.ok(policy, `${look} has no policy`);
    assert.match(policy, /frame-ancestors 'self' file:/, look);
    assert.match(policy, /default-src 'none'/, look);
  }
  // A file a look loads keeps none: the policy belongs to the page.
  const css = await fetch(`${env.base}/shared/tokens.css`);
  assert.equal(css.headers.get("content-security-policy"), null);
  const debug = await fetch(`${env.base}/test/`);
  assert.equal(debug.headers.get("content-security-policy"), null, "the debug page has its own inline script");
});

// MARK: Every look, in the browser

test("every look loads with no Content-Security-Policy violation", { skip: env.skip }, async () => {
  const problems = [];
  const page = await env.page();
  try {
    for (const look of looks) {
      const seen = [];
      const onConsole = (message) => {
        if (message.type() === "error") seen.push(message.text());
      };
      const onError = (error) => seen.push(`page error: ${error.message}`);
      page.on("console", onConsole);
      page.on("pageerror", onError);
      await page.goto(`${env.base}/views/${look}/?demo=1`, { waitUntil: "load" });
      // The demo song's first line is at 1.2 s: the look has drawn something by then.
      await page.waitForTimeout(2500);
      const painted = await page.evaluate(() => ({
        canvas: document.querySelectorAll("canvas").length,
        words: document.body.innerText.trim().length,
      }));
      if (!painted.canvas && !painted.words) problems.push(`${look}: nothing on the page`);
      if (seen.length) problems.push(`${look}: ${seen.join(" | ")}`);
      page.off("console", onConsole);
      page.off("pageerror", onError);
    }
  } finally {
    await page.close();
  }
  assert.deepEqual(problems, [], "a look was blocked or broke");
  assert.ok(looks.length >= 15, `only ${looks.length} looks found`);
});

test("a view reaches the backend's WebSocket through the policy", { skip: env.skip }, async () => {
  const page = await env.page();
  const sockets = [];
  page.on("websocket", (socket) => sockets.push(socket.url()));
  try {
    await page.goto(`${env.base}/views/kinetic/`, { waitUntil: "load" });
    await page.waitForTimeout(3000);
  } finally {
    await page.close();
  }
  assert.ok(sockets.some((url) => url.startsWith(`ws://127.0.0.1:`) && url.endsWith("/ws")),
    `the page opened no backend socket: ${JSON.stringify(sockets)}`);
});

// MARK: Framing

test("the app's own window can show a look in a frame", { skip: env.skip }, async () => {
  // electron/settings/renderer/settings.mjs and the home live preview: a
  // file:// page with a sandboxed iframe pointing at the view.
  const dir = mkdtempSync(path.join(tmpdir(), "afterglow-frame-"));
  const file = path.join(dir, "preview.html");
  writeFileSync(file, embedderPage(`${env.base}/views/kinetic/?demo=1`));

  const page = await env.page();
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  try {
    await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
    await page.waitForTimeout(2500);
    const frame = page.frames().find((candidate) => candidate.url().startsWith(env.base));
    assert.ok(frame, `the look never loaded in the frame: ${JSON.stringify(page.frames().map((f) => f.url()))}`);
    const elements = await frame.evaluate(() => document.querySelectorAll("*").length);
    assert.ok(elements > 20, `the framed look is empty (${elements} elements)`);
    assert.deepEqual(errors.filter((text) => /Content Security Policy|Refused to/.test(text)), [],
      "the policy refused the app's own preview");
  } finally {
    await page.close();
  }
});

test("a page on another origin cannot frame a look", { skip: env.skip }, async () => {
  const target = `${env.base}/views/kinetic/?demo=1`;
  const { server, url } = await startEmbedder(target);
  const page = await env.page();
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  try {
    await page.goto(url, { waitUntil: "load" });
    await page.waitForTimeout(2000);
    const framed = page.frames().filter((frame) => frame.url().startsWith(env.base));
    assert.deepEqual(framed.map((frame) => frame.url()), [], "another site was allowed to frame a look");
    assert.ok(errors.some((text) => /frame-ancestors/.test(text)),
      `the browser said nothing about frame-ancestors: ${JSON.stringify(errors)}`);
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
