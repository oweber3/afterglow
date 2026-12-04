// The view side of the lyric drift suite (mock/drift.py): every case's
// playback messages from the real backend, replayed through the real
// web/shared/client.js, must give exactly the position the Python drift
// scores were computed from (its copy of positionMs + the lyric position
// guard, interpolating with performance.now() between messages), queried at
// the same moments. So the drift table is what views really show. No browser,
// no ports: the messages are fed in directly, and the client's wall clock and
// performance.now() are the simulation's (the PC's clock, and real time).
//
// Run: node --test tests/test_drift_view.mjs (needs .venv; skipped without it)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { AfterglowClient } from "../web/shared/client.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const python = [join(root, ".venv", "Scripts", "python.exe"), join(root, ".venv", "bin", "python")]
  .find((p) => existsSync(p));

function driftRuns() {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-drift-"));
  try {
    const out = join(dir, "drift.json");
    execFileSync(python, ["-m", "mock.drift", "--json", out], { cwd: root, stdio: "pipe", timeout: 120_000 });
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("client.js shows what the drift suite scored, in every case", { skip: !python && "no .venv" }, () => {
  const runs = driftRuns();
  assert.ok(runs.length >= 15, "all cases ran");
  for (const run of runs) {
    let now = { wall: 0, mono: 0 };
    const ag = new AfterglowClient({ autoConnect: false, wallClock: () => now.wall, monoClock: () => now.mono });
    const msgs = run.messages;
    let j = 0;
    let worst = 0;
    for (const [tau, wall, expected] of run.shown) {
      while (j < msgs.length && msgs[j].tau <= tau) {
        now = { wall: msgs[j].wall, mono: msgs[j].tau };
        ag._handle(msgs[j++]);
      }
      now = { wall, mono: tau };
      // No lyrics are loaded, so no built-in lead; offsets are 0. No
      // argument: the client picks its own time, as views do.
      const pos = ag.livePositionMs();
      worst = Math.max(worst, Math.abs(pos - expected));
    }
    assert.ok(run.shown.length > 100, `${run.case}: scored samples`);
    assert.ok(worst < 0.01, `${run.case}: client.js differs from the scored position by ${worst} ms`);
  }
});
