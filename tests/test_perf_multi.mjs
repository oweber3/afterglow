// tests/perf "multi" mode: whatever a run starts (mock, browser, GPU sampler) is stopped on
// success and on any error. Stand-ins only: no browser, no mock process, no PowerShell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./perf/modes/multi.mjs";

const PORT = 8951; // nothing listens here during the test

function setup({ launchFails = false, metricsFail = false, mockFails = null } = {}) {
  const log = [];
  class FakeMock {
    constructor(port) { this.port = port; }
    async start() {
      if (mockFails === "busy") throw new Error("port busy"); // refused before spawning
      this.proc = { pid: 0 };
      log.push("mock start");
      if (mockFails === "slow") throw new Error("mock did not come up");
    }
    async stop() { this.proc = null; log.push("mock stop"); }
    async reposition() {}
    async control() {}
  }
  const browser = {
    async newBrowserCDPSession() { return {}; },
    async close() { log.push("browser close"); },
  };
  const deps = {
    Mock: FakeMock,
    sleep: async () => {},
    async launch() {
      if (launchFails) throw new Error("chromium failed to launch");
      log.push("browser launch");
      return browser;
    },
    gpuMeter() {
      log.push("gpu start");
      return { reset() {}, stop() { log.push("gpu stop"); return []; } };
    },
    async pageMetrics() { return {}; },
    async processInfo() {
      if (metricsFail) throw new Error("metrics failed");
      return [];
    },
  };
  const args = { views: ",", "no-glow": true, settle: 0, seconds: 0.01, port: PORT };
  return { log, deps, args };
}

test("a browser that fails to launch still stops the mock", async () => {
  const { log, deps, args } = setup({ launchFails: true });
  await assert.rejects(run(args, deps), /failed to launch/);
  assert.deepEqual(log, ["mock start", "mock stop"]);
});

test("a metrics failure stops the GPU sampler, the browser and the mock", async () => {
  const { log, deps, args } = setup({ metricsFail: true });
  await assert.rejects(run(args, deps), /metrics failed/);
  for (const s of ["gpu stop", "browser close", "mock stop"]) assert.ok(log.includes(s), `${s}: ${log}`);
});

test("a mock that never came up is still stopped; one already on the port is left alone", async () => {
  let s = setup({ mockFails: "slow" });
  await assert.rejects(run(s.args, s.deps), /did not come up/);
  assert.deepEqual(s.log, ["mock start", "mock stop"]);
  s = setup({ mockFails: "busy" });
  await assert.rejects(run(s.args, s.deps), /port busy/);
  assert.deepEqual(s.log, []);
});

test("a successful run stops everything it started, the sampler once", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "afterglow-multi-test-"));
  try {
    const { log, deps, args } = setup();
    await run({ ...args, out: path.join(dir, "out.json") }, deps);
    assert.deepEqual(log, ["mock start", "browser launch", "gpu start", "gpu stop", "browser close", "mock stop"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
