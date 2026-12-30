import { HOME_LOOKS, galleryLooks, hasMoreBelow, lookFor, nextLook, primaryLabel, screenLook, screenTitle, toggledScreenView } from "./model.mjs";
import { previewEl } from "./previews.mjs";
import { sortMonitors } from "../../settings/renderer/model.mjs";

const knownViews = new Set(HOME_LOOKS.map((look) => look.view));

// The galleries reflow as the window changes. Use the rendered column count
// so Up/Down stay in the same column, even when the last row is incomplete.
export function bindLookKeys(grid) {
  grid.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const tiles = [...grid.querySelectorAll('[role="radio"]:not([hidden]):enabled')];
    const at = tiles.indexOf(event.target);
    if (at < 0) return;
    let next;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = tiles.length - 1; break;
      case "ArrowLeft": next = (at + tiles.length - 1) % tiles.length; break;
      case "ArrowRight": next = (at + 1) % tiles.length; break;
      case "ArrowUp":
      case "ArrowDown": {
        const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
        const first = at % columns;
        const last = first + Math.floor((tiles.length - 1 - first) / columns) * columns;
        if (event.key === "ArrowUp") next = at === first ? last : at - columns;
        else next = at === last ? first : at + columns;
        break;
      }
      default: return;
    }
    event.preventDefault();
    if (at === next) return;
    const tile = tiles[next];
    tile.focus();
    // The tray's Off option closes a window. Leave its activation to Enter,
    // Space or a click instead of applying it while browsing the looks.
    if (!tile.dataset.explicitActivation) tile.click();
  });
}

export function createLookPicker({ setView, setFavourite, onLook }) {
  const $ = (id) => document.getElementById(id);
  const grid = $("look-grid");
  const screenRows = $("screen-rows");
  const rows = new Map();
  const rememberedLooks = new Map();
  const tiles = new Map();
  const favourite = $("look-favourite");
  const filter = $("favourites-filter");
  const star = () => $("star-icon").content.firstElementChild.cloneNode(true);
  favourite.append(star());
  filter.prepend(star());
  let screens = [];
  let selectedId;
  let selectedView = "kinetic";
  let lastArt;
  let favourites = [];
  let favouritesOnly = false;
  let screenSignature;
  let revealSelection = false;
  let followSelection = true;

  for (const look of HOME_LOOKS) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "look-tile";
    tile.title = look.name;
    tile.setAttribute("role", "radio");
    tile.style.setProperty("--look-colour", look.colour);
    const mini = document.createElement("span");
    mini.className = "look-mini";
    const caption = document.createElement("span");
    caption.className = "look-caption";
    const name = document.createElement("span");
    name.textContent = look.name;
    const marker = star();
    marker.classList.add("tile-star");
    caption.append(name, marker);
    tile.append(mini, caption);
    tile.addEventListener("click", () => chooseLook(look.view));
    grid.append(tile);
    tiles.set(look.view, { tile, mini, marker, look });
  }

  function chooseLook(view) {
    const screen = screens.find((item) => item.id === selectedId);
    if (!screen || !knownViews.has(view)) return;
    const tile = tiles.get(view).tile;
    revealSelection = true;
    if (screen.active && screen.view === view) {
      tile.scrollIntoView({ block: "nearest" });
      revealSelection = false;
      return;
    }
    setView(screen.number, view);
  }

  function stepLook(direction) {
    chooseLook(nextLook(selectedView, direction, galleryLooks(favourites, favouritesOnly)));
  }

  favourite.addEventListener("click", () => setFavourite(selectedView, !favourites.includes(selectedView)));
  filter.addEventListener("click", () => {
    favouritesOnly = !favouritesOnly;
    revealSelection = true;
    paintGallery();
  });
  $("look-prev").addEventListener("click", () => stepLook(-1));
  $("look-next").addEventListener("click", () => stepLook(1));

  // A row the grid cuts in half reads as "more below" only when the grid says so: it
  // fades its bottom edge (room.css .has-more) until the last row is in view.
  const syncScrollCue = () => grid.classList.toggle("has-more", hasMoreBelow(grid));
  let lastWidth, lastHeight;
  grid.addEventListener("scroll", () => {
    syncScrollCue();
    // Reflow can itself cause a scroll event before ResizeObserver runs.
    // Only record a browsing position for the already measured layout.
    if (grid.clientWidth !== lastWidth || grid.clientHeight !== lastHeight) return;
    const tile = tiles.get(selectedView)?.tile;
    if (!tile || tile.hidden || !grid.clientHeight) return;
    const bounds = grid.getBoundingClientRect();
    const rect = tile.getBoundingClientRect();
    followSelection = rect.bottom > bounds.top && rect.top < bounds.bottom;
  }, { passive: true });
  new ResizeObserver(() => {
    lastWidth = grid.clientWidth;
    lastHeight = grid.clientHeight;
    // The dock, notices or a change in column count can move the selected
    // tile out of view without changing the selected look.
    const tile = tiles.get(selectedView)?.tile;
    if (followSelection && tile && !tile.hidden && grid.clientHeight) {
      tile.scrollIntoView({ block: "nearest", container: "nearest" });
    }
    syncScrollCue();
  }).observe(grid);

  bindLookKeys(grid);
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if ($("home").offsetParent === null || document.querySelector("dialog[open], :popover-open")) return;
    const target = event.target;
    if (target.closest?.("#progress-hit, #screen-rows, input, select, textarea, [contenteditable]")) return;
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (direction) {
      event.preventDefault();
      stepLook(direction);
    }
  });

  $("apply-look").addEventListener("click", () => {
    for (const screen of screens) {
      if (screen.active) {
        if (screen.view !== selectedView) setView(screen.number, selectedView);
      } else {
        rememberedLooks.set(screen.id, selectedView);
      }
    }
    paintRows();
    onLook(lookFor(selectedView)); // the main screen's look may have changed (lock screen mode)
  });

  function makeRow(id) {
    const row = document.createElement("div");
    row.className = "screen-row";
    row.innerHTML = `
      <button type="button" class="screen-select" aria-pressed="false">
        <span class="screen-chip" aria-hidden="true"></span>
        <span class="screen-text">
          <span class="screen-title-row"><span class="screen-name"></span><span class="screen-main">Main</span></span>
          <span class="screen-look"></span>
        </span>
      </button>
      <button type="button" class="screen-switch" role="switch" aria-checked="false">
        <span class="switch-track" aria-hidden="true"></span>
      </button>`;
    const select = row.querySelector(".screen-select");
    const toggle = row.querySelector(".screen-switch");
    select.addEventListener("click", () => {
      if (selectedId === id) return;
      selectedId = id;
      revealSelection = true;
      paintSelection();
    });
    toggle.addEventListener("click", () => {
      const screen = screens.find((item) => item.id === id);
      setView(screen.number, toggledScreenView(screen, selectedView, rememberedLooks.get(id)));
    });
    return {
      row, select, toggle,
      name: row.querySelector(".screen-name"),
      main: row.querySelector(".screen-main"),
      subtitle: row.querySelector(".screen-look"),
    };
  }

  function paintRows() {
    const connectedIds = new Set(screens.map((screen) => screen.id));
    for (const [id, entry] of rows) {
      if (connectedIds.has(id)) continue;
      entry.row.remove();
      rows.delete(id);
    }

    screens.forEach((screen, index) => {
      const { id, active } = screen;
      const title = screenTitle(screen);
      if (!rows.has(id)) rows.set(id, makeRow(id));
      const entry = rows.get(id);
      const look = lookFor(screenLook(screen, rememberedLooks.get(id), selectedView));
      entry.row.style.setProperty("--look-colour", look.colour);
      entry.select.setAttribute("aria-pressed", String(id === selectedId));
      entry.toggle.setAttribute("aria-checked", String(active));
      entry.name.textContent = title;
      entry.name.title = title;
      entry.main.hidden = !screen.primary;
      entry.subtitle.textContent = active ? look.name : `${look.name}, off`;
      entry.toggle.setAttribute("aria-label", `Show lyrics on ${title}`);
      entry.toggle.title = `Turn ${title} ${active ? "off" : "on"}`;
      if (screenRows.children[index] !== entry.row) {
        screenRows.insertBefore(entry.row, screenRows.children[index] ?? null);
      }
    });

    const sameLook = screens.every((screen) => screenLook(screen, rememberedLooks.get(screen.id), selectedView) === selectedView);
    const name = lookFor(selectedView).name;
    $("apply-look").disabled = sameLook;
    $("apply-look").textContent = sameLook ? `All screens use ${name}` : `Use ${name} on all screens`;
  }

  function paintSelection() {
    const screen = screens.find((item) => item.id === selectedId);
    const view = screenLook(screen, rememberedLooks.get(selectedId));
    if (view !== selectedView) revealSelection = true;
    selectedView = view;
    const look = lookFor(selectedView);
    // A lone screen normally needs no picker. Keep its switch reachable when
    // it's off, including after disconnecting the only screen that was on.
    $("screens-sec").hidden = !screen || (screens.length === 1 && screen.active);
    $("apply-look").hidden = screens.length < 2;
    $("looks-heading").textContent = screen && screens.length > 1 ? `Screen ${screen.number} looks` : "Looks";
    $("look-title").textContent = look.name;
    $("look-description").textContent = look.description;
    document.body.style.setProperty("--look-colour", look.colour);
    document.body.style.setProperty("--look-ember", look.ember);
    document.body.style.setProperty("--look-violet", look.violet);
    onLook(look);
    paintRows();
    paintGallery();
  }

  function paintGallery() {
    const look = lookFor(selectedView);
    // a look Home can't draw can't be starred either
    const starred = !look.unknown && favourites.includes(selectedView);
    favourite.disabled = Boolean(look.unknown);
    favourite.setAttribute("aria-pressed", String(starred));
    favourite.setAttribute("aria-label", starred ? `Remove ${look.name} from favorites` : `Add ${look.name} to favorites`);
    favourite.title = starred ? "Remove from favorites" : "Add to favorites";
    filter.setAttribute("aria-pressed", String(favouritesOnly));
    filter.title = favouritesOnly ? "Show all looks" : "Show only your favorites";
    $("favourites-count").textContent = galleryLooks(favourites, true).length;
    const shown = galleryLooks(favourites, favouritesOnly);
    const hasScreen = screens.some(({ id }) => id === selectedId);
    const tabStop = shown.includes(look) ? selectedView : shown[0]?.view;
    const canStep = hasScreen && (shown.length > 1 || (shown.length === 1 && shown[0] !== look));
    $("look-prev").disabled = !canStep;
    $("look-next").disabled = !canStep;
    const index = shown.indexOf(look);
    $("look-count").textContent = !hasScreen || index < 0 ? "" : `${index + 1} of ${shown.length}`;
    $("screens-empty").hidden = hasScreen;
    filter.hidden = !hasScreen;
    $("favourites-empty").hidden = !hasScreen || shown.length !== 0;
    grid.hidden = !hasScreen || shown.length === 0;

    for (const [view, { tile, marker, look: tileLook }] of tiles) {
      const selected = view === selectedView;
      const isFavourite = favourites.includes(view);
      marker.toggleAttribute("hidden", !isFavourite);
      tile.hidden = !shown.includes(tileLook);
      tile.setAttribute("aria-label", `${tileLook.name}${isFavourite ? ", favorite" : ""}`);
      tile.setAttribute("aria-checked", String(selected));
      tile.disabled = !hasScreen;
      tile.tabIndex = view === tabStop ? 0 : -1;
    }
    if (revealSelection && !grid.hidden && index >= 0) {
      followSelection = true;
      tiles.get(selectedView).tile.scrollIntoView({ block: "nearest" });
    }
    revealSelection = false;
    syncScrollCue();
  }

  function render({ screens: nextScreens = [], fullScreen, favourites: nextFavourites = [] }, art) {
    const sorted = sortMonitors(nextScreens);
    const signature = JSON.stringify([
      sorted.map(({ id, number, view, active, displayName, primary }) => [id, number, view, active, displayName, primary]),
      fullScreen, art, nextFavourites,
    ]);
    if (signature === screenSignature) return;
    screenSignature = signature;
    const previousViews = new Map(screens.map(({ id, view }) => [id, view]));
    for (const screen of sorted) {
      if (knownViews.has(screen.view) && (screen.active || screen.view !== previousViews.get(screen.id))) {
        rememberedLooks.set(screen.id, screen.view);
      }
    }
    screens = sorted;
    favourites = nextFavourites;
    if (!screens.some((screen) => screen.id === selectedId) && screens.length) {
      selectedId = screens[0].id;
      revealSelection = true;
    }
    updateArt(art);
    const leavingSwitch = screens.length === 1 && screens[0].active && screenRows.contains(document.activeElement);
    paintSelection();
    const primary = $("primary");
    // Lyrics can still be on after the last screen is turned off or unplugged: keep the way to stop them.
    const canStart = screens.some((screen) => screen.active);
    primary.setAttribute("aria-disabled", String(!fullScreen && !canStart));
    primary.setAttribute("aria-pressed", String(Boolean(fullScreen)));
    if (canStart && screens.length === 1) primary.removeAttribute("aria-describedby");
    else primary.setAttribute("aria-describedby", "primary-label");
    $("live-dot").hidden = !fullScreen;
    $("primary-label").textContent = primaryLabel(Boolean(fullScreen) && !canStart, screens);
    if (leavingSwitch) primary.focus();
  }

  // The look picked for the main screen (on or off), for lock screen mode: null with no screens.
  render.mainScreenLook = () => {
    const screen = screens.find((item) => item.primary) ?? screens[0];
    return screen ? screenLook(screen, rememberedLooks.get(screen.id)) : null;
  };
  return render;

  function updateArt(art) {
    if (art === lastArt) return;
    for (const [view, { mini }] of tiles) {
      if (!mini.firstChild || view === "album_art") {
        mini.replaceChildren(previewEl(view, { art: view === "album_art" ? art : null }));
      }
    }
    lastArt = art;
  }
}
