import { defineConfig } from "@playwright/test";

// One shared mock, one worker: tests drive the mock's global state.
export default defineConfig({
  testDir: ".",
  testMatch: "views.spec.mjs",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  snapshotPathTemplate: "{testDir}/baselines/{arg}{ext}",
  outputDir: "./test-results",
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      // Tolerance for continuous animation (twinkling stars, typing dots, glow):
      // a pixel differs if its color distance > threshold, and the shot fails
      // only if more than 1.5% of pixels differ. Real layout/color regressions
      // move far more than that; per-pixel noise does not.
      threshold: 0.2,
      maxDiffPixelRatio: 0.015,
    },
  },
  use: {
    browserName: "chromium",
    deviceScaleFactor: 1,
    headless: true,
    timezoneId: "UTC",
    locale: "en-US",
    // New headless mode with GPU rasterization allowed, vsync-driven rAF (~display rate).
    launchOptions: { args: ["--headless=new", "--enable-gpu-rasterization", "--ignore-gpu-blocklist"] },
  },
});
