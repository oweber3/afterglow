'use strict';
// Turn the backend's `monitors` message + Electron's displays + local
// overrides into the list of screens to show. Pure functions, no Electron.

const { matchMonitors } = require('./match');
const { defaultViewForDisplay, isSafeViewName } = require('./views');

// overrides: { allEnabled: {value, until} | null, views: Map(id -> {value, until, enabledBy?}) }
// A view override with `enabledBy` also switches its screen on (controller.js viewOverride).
function emptyOverrides() {
  return { allEnabled: null, views: new Map() };
}

function live(o, now) {
  return o && o.until > now ? o : null;
}

function byPosition(a, b) {
  return a.x - b.x || a.y - b.y;
}

function isActive(allEnabled, enabled, view) {
  return Boolean(allEnabled && enabled && isSafeViewName(view) && view !== 'off');
}

// Returns {source, allEnabled, entries}. source is 'backend' (a monitors
// message), 'defaults' (no monitors message: built-in defaults per display)
// or 'none' (nothing to show yet). Entries are numbered 1.. left to right,
// which is the number used by Ctrl+Alt+<n>.
function buildLayout({ monitorsMsg = null, usingDefaults = false, displays = [], overrides = emptyOverrides(), now = Date.now() } = {}) {
  const allOv = live(overrides.allEnabled, now);
  const viewOv = (id) => live(overrides.views.get(id), now);

  if (monitorsMsg && Array.isArray(monitorsMsg.monitors)) {
    const allEnabled = allOv ? allOv.value : monitorsMsg.all_enabled !== false;
    const monitors = monitorsMsg.monitors
      .filter((m) => m && typeof m.id === 'string' && [m.x, m.y, m.width, m.height].every(Number.isFinite))
      .slice()
      .sort(byPosition);
    const matches = matchMonitors(monitors, displays);
    const entries = monitors.map((m, i) => {
      const vo = viewOv(m.id);
      const view = vo ? vo.value : m.view;
      const enabled = Boolean(vo && vo.enabledBy) || m.enabled !== false;
      const overridden = Boolean(vo || allOv);
      const active = !overridden && typeof m.active === 'boolean' && isSafeViewName(view)
        ? m.active
        : isActive(allEnabled, enabled, view);
      return {
        number: i + 1,
        id: m.id,
        name: m.name || `Display ${i + 1}`,
        primary: Boolean(m.primary),
        view,
        enabled,
        active,
        display: matches.get(m.id) || null,
      };
    });
    return { source: 'backend', allEnabled, entries };
  }

  if (usingDefaults) {
    const allEnabled = allOv ? allOv.value : true;
    const sorted = displays.slice().sort((a, b) => byPosition(a.physical, b.physical));
    const entries = sorted.map((d, i) => {
      const id = `display-${d.id}`;
      const vo = viewOv(id);
      const view = vo ? vo.value : defaultViewForDisplay(d);
      return {
        number: i + 1,
        id,
        name: `Display ${i + 1}`,
        primary: Boolean(d.primary),
        view,
        enabled: true,
        active: isActive(allEnabled, true, view),
        display: d,
      };
    });
    return { source: 'defaults', allEnabled, entries };
  }

  return { source: 'none', allEnabled: allOv ? allOv.value : true, entries: [] };
}

// Screens that should have a window: active and matched to a display.
function enabledEntries(layout) {
  return layout.entries.filter((e) => e.active && e.display);
}

// Drop overrides that expired or that the backend now confirms.
function pruneOverrides(overrides, monitorsMsg, now) {
  const out = emptyOverrides();
  const a = live(overrides.allEnabled, now);
  if (a && !(monitorsMsg && monitorsMsg.all_enabled === a.value)) out.allEnabled = a;
  const byId = new Map(((monitorsMsg && monitorsMsg.monitors) || []).map((m) => [m.id, m]));
  for (const [id, o] of overrides.views) {
    if (!live(o, now)) continue;
    const m = byId.get(id);
    if (m && m.view === o.value && (!o.enabledBy || m.enabled !== false)) continue;
    out.views.set(id, o);
  }
  return out;
}

// A stable string for "did anything visible change".
function layoutSignature(layout) {
  return JSON.stringify([
    layout.source,
    layout.allEnabled,
    layout.entries.map((e) => [e.number, e.id, e.name, e.view, e.enabled, e.active, e.display ? [e.display.id, e.display.bounds] : null]),
  ]);
}

module.exports = { buildLayout, enabledEntries, pruneOverrides, emptyOverrides, layoutSignature };
