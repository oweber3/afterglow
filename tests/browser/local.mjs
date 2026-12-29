// Real renderer modules and styles. Only files in this checkout can answer requests.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { extname, relative, resolve } from "node:path";
import { existsSync } from "node:fs";

const require = createRequire(new URL("../visual/package.json", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
export const origin = "http://127.0.0.1:18953";

export async function localPage(t, viewport = { width: 1000, height: 740 }) {
  let chromium;
  try { ({ chromium } = require("playwright")); } catch (err) {
    if (err.code !== "MODULE_NOT_FOUND" || process.env.AFTERGLOW_REQUIRE_BROWSER) throw err;
    t.skip("Install tests/visual dependencies and Chromium to run renderer checks");
    return;
  }
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, reducedMotion: "reduce", serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", err => errors.push(err));
  t.after(() => { if (errors.length) throw errors[0]; });
  page.setDefaultTimeout(2500);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const path = resolve(root, "." + decodeURIComponent(url.pathname));
    if (url.origin !== origin || relative(root, path).startsWith("..")) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
    if (!existsSync(path)) return route.abort();
    const type = [".js", ".mjs"].includes(extname(path)) ? "text/javascript" : undefined;
    return route.fulfill({ path, contentType: type });
  });
  return page;
}
