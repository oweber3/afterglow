import { DEFAULTS, FONT_OPTIONS, flattenState, viewGroupsFrom, viewTextScale } from "../../settings/renderer/model.mjs";

export function customiseOptions(group, settings) {
  if (!group) return [];
  const values = { ...DEFAULTS, ...flattenState(settings) };
  const rows = [];
  if (group.textScale) rows.push(["Lyric size", `${Math.round(viewTextScale(values, group.folder) * 100)}%`]);
  if (group.follows.includes("lyrics_font")) {
    const font = FONT_OPTIONS.find(([value]) => value === values.lyrics_font)?.[1] ?? "Look default";
    rows.push(["Lyric font", font]);
  }
  for (const row of group.rows.filter(({ pin, needs }) => pin && (!needs || values[needs]))) {
    const value = values[row.key];
    const label = row.type === "switch"
      ? (value ? "On" : "Off")
      : row.options.find(([choice]) => choice === value)?.[1] ?? value;
    if (label != null) rows.push([row.label, label]);
  }
  return rows;
}

export function createCustomise(bridge) {
  const popover = document.getElementById("customise-popover");
  const title = document.getElementById("customise-title");
  const options = document.getElementById("customise-options");
  let look;
  let settings;
  let origin;
  let groups;
  let loading = false;

  function paint() {
    if (!look) return;
    title.textContent = `Customise ${look.name}`;
    const group = groups?.find(({ view }) => view === look.view);
    const rows = customiseOptions(group, settings);
    options.replaceChildren(...rows.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      const detail = document.createElement("dd");
      term.textContent = label;
      detail.textContent = value;
      return [term, detail];
    }));
    options.hidden = rows.length === 0;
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

  document.getElementById("customise-settings").addEventListener("click", () => {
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
