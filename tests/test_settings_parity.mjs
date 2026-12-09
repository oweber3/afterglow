// Settings parity: the backend (Python), the settings window (JavaScript) and the mock feed
// (mock/feed.py) all carry a list of settings, and the `settings` message is the contract between
// them (README, message format v1). A setting added to one list and not to the others is a field
// some screens never see, or a control the mock's feed cannot show.
//
// The mock used to omit four of them (motion_artwork, motion_backgrounds, lyrics_kpoe,
// lyrics_netease) while the backend sent them in every `settings` message (AG78), and then
// rejected them in set_settings like any other unknown key, so a client could not turn one off.
//
// So the lists must match (below), and so must the rules: every setting the backend accepts can
// be set in the mock and comes back changed.
//
// Run: node --test tests/test_settings_parity.mjs (needs .venv; skipped without it)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const python = [join(root, ".venv", "Scripts", "python.exe"), join(root, ".venv", "bin", "python")]
  .find((p) => existsSync(p));

// What the backend sends, with its defaults, what the mock feed sends the same way, and one
// non-default value per backend setting: the backend's own validate_setting picks it, then the
// mock is asked to set it and its `settings` message is read back.
const PYTHON = `
import json, sys
sys.path.insert(0, "mock")
sys.path.insert(0, ".")
from afterglow.config import CHOICES, DEFAULTS, SETTABLE_KEYS, SETTINGS_KEYS, VIEW_OPTIONS, validate_setting
from afterglow.protocol import LIGHTS_DEFAULTS
import feed

# Candidate values, in a fixed order (sorted sets: the same run gives the same values). The
# backend judges them, so this list never repeats its rules: a new setting none of them fits
# shows up as missing, and gets a value here.
CANDIDATES = (sorted({v for values in CHOICES.values() for v in values}
                     | {v for spec in VIEW_OPTIONS.values() for v in spec["values"]})
              + ["#123456", {"song-1": 500}, {"bubbles": 1.15}, ["light:a"]])
NUMBERS = [500, 0.5, 1.1, 5, -500, 0.25, 3, 12, 20, 60, 100]


def non_default(key):
    """(a value the backend accepts for key, what it normalizes it to), other than the default."""
    default = DEFAULTS[key]
    for value in ([not default] if isinstance(default, bool) else []) + NUMBERS + CANDIDATES:
        ok, normalized = validate_setting(key, value)
        if ok and normalized != default:
            return value, normalized
    return None, None


updates = {"set": {}, "want": {}, "read": {}, "rejected": {}, "missing": [], "settable": list(SETTABLE_KEYS)}
for key in SETTABLE_KEYS:
    value, normalized = non_default(key)
    if value is None:
        updates["missing"].append(key)
        continue
    state = feed.State()
    updates["set"][key] = value
    updates["want"][key] = normalized
    updates["rejected"][key] = state.set_settings({key: value})
    updates["read"][key] = (state.monitors_msg()["all_enabled"] if key == "all_monitors_enabled"
                            else state.settings_msg()[key])

mock = feed.State().settings_msg()
print(json.dumps({
    "backend": {k: DEFAULTS[k] for k in SETTINGS_KEYS},
    "lights": {k: v for k, v in LIGHTS_DEFAULTS.items()},
    "mock": {k: v for k, v in mock.items() if k not in ("v", "type")},
    "updates": updates,
}))
`;

function pythonLists() {
  // One run: starting Python and importing the backend costs about a second.
  cache ??= JSON.parse(execFileSync(python, ["-c", PYTHON], { cwd: root, encoding: "utf8", timeout: 60_000 }));
  return cache;
}
let cache = null;

const js = await import(pathToFileURL(join(root, "electron", "settings", "renderer", "model.mjs")).href);

// Sent in `settings`, and known to the settings window, but not a row of its own there:
//   song_offsets_ms   changed by the timing controls beside the lyrics, not by a settings row.
//   lyrics_extra      no control anywhere in the UI yet (a backend setting to hand-edit; see the
//                     "Requested changes" in the audit work). Listed, not ignored: a new setting
//                     with no control has to be a deliberate addition to this list.
// Also not compared as a default: the window keeps lyrics_text_scale_views flat, one key per
// view ("lyrics_text_scale_views.bubbles", model.mjs TEXT_SCALE_VIEWS_KEY).
const NOT_IN_THE_WINDOW = ["lyrics_extra", "song_offsets_ms"];
const FLAT_IN_THE_WINDOW = ["lyrics_text_scale_views"];

test("the backend, the settings window and the mock feed send the same settings", { skip: !python && "no .venv" }, () => {
  const { backend, lights, mock } = pythonLists();
  const sent = { ...backend, ...lights };  // the settings message, plus the lights fields

  // The mock carries every setting the backend sends, with the same default.
  assert.deepEqual(Object.keys(mock).sort(), Object.keys(sent).sort(),
    "the mock omits a setting the backend sends, or invents one");
  for (const key of Object.keys(sent)) {
    assert.deepEqual(mock[key], sent[key], `the mock's ${key} default`);
  }

  // The settings window knows them all, and adds the monitors' master switch (its own row).
  const windowKeys = [...Object.keys(sent).filter((k) => !NOT_IN_THE_WINDOW.includes(k)), "all_monitors_enabled"];
  assert.deepEqual([...js.SETTING_KEYS].sort(), windowKeys.sort(),
    "a setting one side has and the other does not");
  for (const key of Object.keys(sent)) {
    if (FLAT_IN_THE_WINDOW.includes(key) || NOT_IN_THE_WINDOW.includes(key)) continue;
    assert.deepEqual(js.DEFAULTS[key], sent[key], `the settings window's ${key} default`);
  }
});

test("the four settings the mock used to leave out are in all three lists", { skip: !python && "no .venv" }, () => {
  const { backend, mock } = pythonLists();
  for (const key of ["motion_artwork", "motion_backgrounds", "lyrics_kpoe", "lyrics_netease"]) {
    assert.equal(typeof backend[key], "boolean", `the backend's ${key}`);
    assert.equal(mock[key], backend[key], `the mock's ${key}`);
    assert.equal(js.DEFAULTS[key], backend[key], `the settings window's ${key}`);
    assert.ok(js.SETTING_KEYS.includes(key), `the settings window handles ${key}`);
  }
});

test("the mock can change every setting the backend accepts", { skip: !python && "no .venv" }, () => {
  const { updates } = pythonLists();
  const { set, want, read, rejected, missing, settable } = updates;

  // Every setting gets a value the backend accepts (picked in PYTHON); one with none comes back
  // as missing, so a new setting has to be given a value there.
  assert.deepEqual(missing, [], "no non-default value for these settings: add one to CANDIDATES");
  assert.deepEqual([...Object.keys(set), ...missing].sort(), [...settable].sort(),
    "a setting the backend accepts was not tried");

  for (const key of Object.keys(set)) {
    const value = JSON.stringify(set[key]);
    assert.deepEqual(rejected[key], [], `the mock rejects ${key} = ${value}, which the backend accepts`);
    assert.deepEqual(read[key], want[key], `the mock's ${key} after setting it to ${value}`);
  }
});
