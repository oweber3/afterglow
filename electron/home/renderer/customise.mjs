import {
  DEFAULTS, FONT_OPTIONS, TEXT_SCALE, flattenState, rowControl, viewGroupsFrom, viewTextScale,
} from "../../settings/renderer/model.mjs";

const percent = (x) => `${Math.round(x * 100)}%`;
// "view" (the default) keeps each look's own font; without it the box would show blank.
const FONTS = [["view", "Look's own"], ...FONT_OPTIONS];

// The controls the Customise popover offers for one look: its lyric size, the lyric font when the
// view follows one, and the options the view keeps up front (the same list the in-screen quick
// panel and the settings window read). Each control knows the patch it sends; main.js and the
// settings window check it again before anything is saved.
export function customiseControls(group, settings) {
  if (!group) return [];
  const values = { ...DEFAULTS, ...flattenState(settings) };
  const out = [];
  if (group.textScale) {
    const size = viewTextScale(values, group.folder);
    out.push({
      id: "size", label: "Lyric size", kind: "range", value: size, text: percent(size),
      min: TEXT_SCALE.min, max: TEXT_SCALE.max, step: TEXT_SCALE.step,
      patch: (value) => ({ lyrics_text_scale_views: { [group.folder]: value } }),
    });
  }
  if (group.follows.includes("lyrics_font")) {
    out.push({
      id: "font", label: "Lyric font", kind: rowControl({ font: true, options: FONTS }),
      value: values.lyrics_font, options: FONTS,
      patch: (value) => ({ lyrics_font: value }),
    });
  }
  for (const row of group.rows.filter(({ pin, needs }) => pin && (!needs || values[needs]))) {
    const value = values[row.key] ?? DEFAULTS[row.key];
    if (row.type === "switch") {
      out.push({
        id: row.key, label: row.label, kind: "switch", value: value === true,
        patch: (on) => ({ [row.key]: on === true }),
      });
    } else if (Array.isArray(row.options)) {
      out.push({
        id: row.key, label: row.label, kind: rowControl(row), value, options: row.options,
        patch: (choice) => ({ [row.key]: choice }),
      });
    }
  }
  return out;
}

// How far along a slider is, for its filled track (room.css .customise-range).
function fillRange(input) {
  const min = Number(input.min), max = Number(input.max);
  const at = max > min ? (Number(input.value) - min) / (max - min) : 0;
  input.style.setProperty("--fill", `${Math.round(Math.min(1, Math.max(0, at)) * 1000) / 10}%`);
}

// Pure: how tall a dropdown list may be. It drops straight down from its box; when the window's
// bottom edge leaves room for only part of it, the height stops halfway through a row, so the cut
// row shows there is more to scroll to. null: the whole list fits.
export function listHeight(count, boxTop, viewHeight, { row = 28, padding = 8, margin = 8 } = {}) {
  const full = count * row + padding;
  const room = viewHeight - margin - boxTop;
  if (full <= room) return null;
  const rows = Math.max(1, Math.floor((room - padding / 2) / row - 0.5));
  return Math.round(padding / 2 + (rows + 0.5) * row);
}

// Before a dropdown opens (room.css .customise-select::picker): the box it grows out of, and how
// far it may grow.
function placeList(select) {
  const box = select.getBoundingClientRect();
  const max = listHeight(select.options.length, box.top, innerHeight);
  select.style.setProperty("--list-left", `${Math.round(box.left)}px`);
  select.style.setProperty("--list-top", `${Math.round(box.top)}px`);
  select.style.setProperty("--list-width", `${Math.round(box.width)}px`);
  select.style.setProperty("--list-box", `${Math.round(box.height)}px`);
  if (max === null) select.style.removeProperty("--list-max");
  else select.style.setProperty("--list-max", `${max}px`);
  select.classList.toggle("list-scrolls", max !== null);
}

export function createCustomise(bridge) {
  const popover = document.getElementById("customise-popover");
  const title = document.getElementById("customise-title");
  const options = document.getElementById("customise-options");
  const settingsBtn = document.getElementById("customise-settings");
  let look;
  let settings;
  let origin;
  let groups;
  let loading = false;
  let painted = ""; // which controls the popover holds, so a settings echo updates them in place
  const shown = new Map(); // control id -> what updates it: { control, box, input?, output?, buttons? }

  function send(control, value) {
    if (!look) return;
    bridge.action("setViewOptions", { view: look.view, patch: control.patch(value) });
  }

  // A slider sends at most every 150 ms while it is dragged, and once more when let go.
  let rangeTimer = null;
  let rangeSent = 0;
  function sendRange(control, value, output, final) {
    output.textContent = percent(value);
    const now = Date.now();
    if (final || now - rangeSent >= 150) {
      clearTimeout(rangeTimer);
      rangeTimer = null;
      rangeSent = now;
      send(control, value);
      return;
    }
    clearTimeout(rangeTimer);
    rangeTimer = setTimeout(() => {
      rangeTimer = null;
      rangeSent = Date.now();
      const input = shown.get(control.id)?.input;
      if (input) send(control, Number(input.value));
    }, 150);
  }

  function labelFor(control) {
    const label = document.createElement("label");
    label.className = "customise-label";
    label.textContent = control.label;
    return label;
  }

  function addRow(control) {
    const row = document.createElement("div");
    row.className = "customise-row";
    row.dataset.key = control.id;
    const entry = { control, box: row, input: null, output: null, buttons: null };
    if (control.kind === "range") {
      row.classList.add("wide");
      const label = labelFor(control);
      label.htmlFor = `customise-${control.id}`;
      const output = document.createElement("output");
      output.className = "customise-value";
      output.textContent = control.text;
      label.append(output);
      const input = document.createElement("input");
      input.type = "range";
      input.id = `customise-${control.id}`;
      input.className = "customise-range";
      Object.assign(input, { min: control.min, max: control.max, step: control.step, value: control.value });
      fillRange(input);
      input.addEventListener("input", () => {
        fillRange(input);
        sendRange(control, Number(input.value), output, false);
      });
      input.addEventListener("change", () => sendRange(control, Number(input.value), output, true));
      row.append(label, input);
      Object.assign(entry, { input, output });
    } else if (control.kind === "switch") {
      const label = labelFor(control);
      label.htmlFor = `customise-${control.id}`;
      const input = document.createElement("input");
      input.type = "checkbox";
      input.id = `customise-${control.id}`;
      input.className = "switch";
      input.setAttribute("role", "switch");
      input.checked = control.value === true;
      input.addEventListener("change", () => send(control, input.checked));
      row.append(label, input);
      entry.input = input;
    } else if (control.kind === "chips") {
      row.classList.add("wide");
      const name = document.createElement("span");
      name.className = "customise-label";
      name.id = `customise-${control.id}-label`;
      name.textContent = control.label;
      const group = document.createElement("div");
      group.className = "customise-chips";
      group.setAttribute("role", "group");
      group.setAttribute("aria-labelledby", name.id);
      const buttons = control.options.map(([value, text]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.dataset.value = value;
        b.textContent = text;
        b.setAttribute("aria-pressed", String(value === control.value));
        b.addEventListener("click", () => {
          for (const other of buttons) other.setAttribute("aria-pressed", String(other === b));
          send(control, value);
        });
        return b;
      });
      group.append(...buttons);
      row.append(name, group);
      entry.buttons = buttons;
    } else {
      const label = labelFor(control);
      label.htmlFor = `customise-${control.id}`;
      const select = document.createElement("select");
      select.id = `customise-${control.id}`;
      select.className = "customise-select";
      for (const [value, text] of control.options) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
      }
      select.value = String(control.value);
      select.addEventListener("change", () => send(control, select.value));
      select.addEventListener("pointerdown", () => placeList(select));
      select.addEventListener("keydown", () => placeList(select));
      row.append(label, select);
      entry.input = select;
    }
    return { row, entry };
  }

  // The value a control shows now, unless the user is using it: their own input wins until the
  // feed echoes it back.
  function sync(controls) {
    for (const control of controls) {
      const entry = shown.get(control.id);
      if (!entry) continue;
      const busy = Boolean(entry.box.contains(document.activeElement)) || entry.input?.matches(":active");
      if (control.kind === "chips") {
        for (const b of entry.buttons) b.setAttribute("aria-pressed", String(b.dataset.value === String(control.value)));
      } else if (control.kind === "switch") {
        if (!busy) entry.input.checked = control.value === true;
      } else if (!busy) {
        if (String(entry.input.value) !== String(control.value)) entry.input.value = String(control.value);
        if (entry.output) {
          entry.output.textContent = control.text;
          fillRange(entry.input);
        }
      }
    }
  }

  function build(controls, key) {
    shown.clear();
    const ready = Boolean(settings);
    const rows = controls.map((control) => {
      const { row, entry } = addRow(control);
      entry.input?.toggleAttribute("disabled", !ready);
      shown.set(control.id, entry);
      return row;
    });
    options.replaceChildren(...rows);
    painted = key;
  }

  function paint() {
    if (!look) return;
    title.textContent = `Customize ${look.name}`;
    const group = groups?.find(({ view }) => view === look.view);
    const controls = customiseControls(group, settings);
    // Rebuild when the controls themselves change (another look, the option list arriving) or
    // when the backend starts answering; otherwise only their values change, so a control the
    // user is holding keeps its focus and its drag.
    const key = `${controls.map((control) => control.id).join()}|${settings ? "live" : "waiting"}`;
    if (key !== painted) build(controls, key);
    else sync(controls);
    options.hidden = controls.length === 0;
  }

  popover.addEventListener("beforetoggle", async (event) => {
    if (event.newState !== "open") return;
    paint();
    if (groups || loading || !origin) return;
    loading = true;
    try {
      const result = await fetch(new URL("/shared/data/viewoptions.json", origin), { cache: "no-cache" });
      if (result.ok) {
        groups = viewGroupsFrom(await result.json());
        if (popover.matches(":popover-open")) paint();
      }
    } catch {
      // The Settings button is available while the backend starts or reconnects.
    } finally {
      loading = false;
    }
  });

  settingsBtn.addEventListener("click", () => {
    popover.hidePopover();
    if (look) bridge.action("openSettings", { view: look.view });
  });

  return (nextLook, nextSettings, nextOrigin) => {
    look = nextLook;
    settings = nextSettings;
    origin = nextOrigin;
    if (popover.matches(":popover-open")) paint();
  };
}
