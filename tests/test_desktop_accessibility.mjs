import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { localPage, origin } from "./browser/local.mjs";

const screen = { number: 1, id: "a", name: "Desk", active: true, view: "kinetic" };
async function desktop(t, windowName, setup = false) {
  const page = await localPage(t);
  if (!page) return;
  await page.addInitScript(() => {
    window.actions = [];
    window.afterglowFlyout = window.afterglowHome = window.afterglowSettings = {
      onMessage(fn) { window.send = fn; }, ready() {}, size() {}, stopSnapshots() {},
      action(...args) { actions.push(args); },
      async setAppPrefs(prefs) { actions.push(prefs); return prefs; },
    };
  });
  await page.goto(`${origin}/electron/${windowName}/renderer/index.html`);
  if (windowName !== "settings") {
    await page.evaluate(app => window.send({ type: "snapshot", app }), {
      screens: [screen], setup, hotkeys: [{ label: "Show lyrics", keys: "F2", ok: true }],
    });
  }
  return page;
}

for (const name of ["home", "flyout"]) {
  test(`${name} look radios have one tab stop and support arrows, Home and End`, async t => {
    const page = await desktop(t, name, true);
    if (!page) return;
    if (name === "home") {
      for (let i = 0; i < 2; i++) await page.click('[data-setup="next"]');
    } else await page.click("#rows .row");
    const radios = page.locator((name === "home" ? "#setup-looks" : "#rows") + ' [role="radio"]');
    const tabs = () => radios.evaluateAll(nodes => nodes.filter(n => n.tabIndex === 0).length);
    assert.equal(await tabs(), 1);
    await page.locator((name === "home" ? "#setup-looks" : "#rows") + ' [aria-checked="true"]').focus();
    const count = await radios.count();
    const columns = await radios.first().evaluate(n => getComputedStyle(n.parentElement).gridTemplateColumns.split(" ").length);
    // Up and Down stay in the column, wrapping between the first and last rows.
    const bottom = Math.floor((count - 1) / columns) * columns;
    for (const [key, index] of [["End", count - 1], ["ArrowRight", 0], ["ArrowRight", 1], ["Home", 0], ["ArrowUp", bottom], ["ArrowDown", 0]]) {
      await page.keyboard.press(key);
      const radio = radios.nth(index);
      assert.ok(await radio.evaluate(n => n === document.activeElement), key);
      assert.equal(await tabs(), 1);
      // The flyout's Off closes a window, so browsing to it only moves the focus.
      if (await radio.evaluate(n => n.dataset.explicitActivation === "true")) {
        assert.equal(await radio.getAttribute("aria-checked"), "false");
        assert.equal(await page.evaluate(() => actions.some(a => a[1]?.view === "off")), false);
        continue;
      }
      assert.ok(await radio.evaluate(n => n.tabIndex === 0 && n.getAttribute("aria-checked") === "true"), key);
      const action = await page.evaluate(() => actions.findLast(a => a[0] === "setView"));
      const view = await radio.evaluate(n => n.dataset.view ?? n.dataset.key.slice(7));
      // Returning to the look already in use sends nothing.
      assert.deepEqual(action?.[1] ?? { number: 1, view: "kinetic" }, { number: 1, view });
    }
  });
}

test("Home keeps one toggle name, a reachable disabled reason and readable shortcuts", async t => {
  const page = await desktop(t, "home");
  if (!page) return;
  const button = page.locator("#primary");
  for (const fullScreen of [false, true]) {
    await page.evaluate(fullScreen => send({ type: "app", fullScreen }), fullScreen);
    assert.equal(await button.getAttribute("aria-pressed"), String(fullScreen));
    assert.equal(await page.getByRole("button", { name: "Show lyrics", exact: true }).count(), 1);
  }
  await page.evaluate(() => send({ type: "app", fullScreen: false, screens: [] }));
  await button.focus();
  assert.ok(await button.evaluate(n => n === document.activeElement));
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  assert.match(await button.evaluate(n => document.getElementById(n.getAttribute("aria-describedby")).textContent), /looking for screens/i);
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await button.evaluate(n => n.click());
  assert.equal(await page.evaluate(() => actions.some(a => a[0] === "toggleFullScreen")), false);
  await page.evaluate(screens => send({ type: "app", screens }), [{ ...screen, active: false }]);
  assert.match(await page.locator("#primary-label").textContent(), /turn on a screen/i);
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await page.evaluate(() => send({ type: "app", fullScreen: true }));
  assert.equal(await button.getAttribute("aria-disabled"), "false", "lyrics can be stopped with every screen off");
  assert.equal(await page.locator("#primary-label").textContent(), "Stop lyrics");
  assert.match(await page.locator("#keys caption").textContent(), /shortcuts/i);
  assert.deepEqual(await page.locator("#keys th[scope=col]").allTextContents(), ["Shortcut", "Action"]);
  assert.notEqual(await page.locator("#keys").evaluate(n => getComputedStyle(n).userSelect), "none");
});

test("Floating names include the printed size controls", () => {
  const html = readFileSync(new URL("../web/views/floating/index.html", import.meta.url), "utf8");
  assert.match(html, /aria-label="A−[^"]*Smaller text/i);
  assert.match(html, /aria-label="A\+[^"]*Bigger text/i);
});

test("Settings shows the same Keep running choice as setup and inverts only on save", async t => {
  const page = await desktop(t, "settings");
  if (!page) return;
  await page.evaluate(() => send({ type: "snapshot", appPrefs: { close_quits: false } }));
  await page.getByRole("tab", { name: "General" }).click();
  const toggle = page.getByRole("switch", { name: /Keep running when I close the window/ });
  assert.ok(await toggle.isChecked());
  await toggle.click();
  assert.deepEqual(await page.evaluate(() => actions.at(-1)), { close_quits: true });
  assert.equal(await toggle.isChecked(), false);
  await toggle.click();
  assert.deepEqual(await page.evaluate(() => actions.at(-1)), { close_quits: false });
  assert.notEqual(await page.locator("#close-quits-note").evaluate(n => getComputedStyle(n).userSelect), "none");
});
