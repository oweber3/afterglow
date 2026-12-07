// The desktop window bounds are in DIPs, independent of the canvas or its pixel ratio.
export function parseSuite(raw, width, height) {
  try {
    const data = JSON.parse(raw);
    if (data?.v === 1 && typeof data.me === "string" && Array.isArray(data.screens)) {
      const screens = data.screens;
      const ids = new Set();
      let lyrics = 0, covers = 0, screen = null;
      for (const s of screens) {
        if (!s || typeof s.id !== "string" || !s.id || ids.has(s.id) ||
            !["lyrics", "cover", "space"].includes(s.role) || typeof s.tv !== "boolean" ||
            ![s.x, s.y, s.w, s.h, s.x + s.w, s.y + s.h].every(Number.isFinite) ||
            s.w <= 0 || s.h <= 0) break;
        ids.add(s.id);
        if (s.role === "lyrics") lyrics++;
        if (s.role === "cover") covers++;
        if (s.id === data.me) screen = s;
      }
      if (screen && ids.size === screens.length && lyrics === 1 && covers === Number(screens.length > 1)) {
        return { screens, screen };
      }
    }
  } catch { /* A browser outside the desktop app may have no valid suite. */ }
  const screen = { id: "local", role: "lyrics", x: 0, y: 0, w: width, h: height, tv: false };
  return { screens: [screen], screen };
}

function sharedEdge(a, b) {
  const left = Math.max(a.x, b.x), right = Math.min(a.x + a.w, b.x + b.w);
  const top = Math.max(a.y, b.y), bottom = Math.min(a.y + a.h, b.y + b.h);
  if (top < bottom) {
    if (a.x === b.x + b.w) return { axis: "x", direction: -1, at: a.x };
    if (a.x + a.w === b.x) return { axis: "x", direction: 1, at: b.x };
  }
  if (left < right) {
    const across = (left + right) / 2;
    if (a.y === b.y + b.h) return { axis: "y", direction: -1, at: a.y, across };
    if (a.y + a.h === b.y) return { axis: "y", direction: 1, at: b.y, across };
  }
  return null;
}

export function flowOn(screens, option = "auto") {
  if (screens.length <= 1 || option === "off") return false;
  if (option === "on") return true;
  return !screens.some((s) => s.tv) &&
    screens.every((s) => screens.some((other) => other !== s && sharedEdge(s, other)));
}

// Forced flow also works when windows are separated (e.g. the mock-up's
// monitor and TV). Use the side facing the nearest screen in that case.
function nearestEdge(a, neighbours) {
  let edge = null, nearest = Infinity;
  for (const b of neighbours) {
    const dx = Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w);
    const dy = Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h);
    const distance = Math.hypot(dx, dy);
    if (distance >= nearest) continue;
    nearest = distance;
    const bx = b.x + b.w / 2, by = b.y + b.h / 2;
    if (dx > 0 || (dy === 0 && Math.abs(bx - a.x - a.w / 2) >= Math.abs(by - a.y - a.h / 2))) {
      const direction = bx < a.x + a.w / 2 ? -1 : 1;
      edge = { axis: "x", direction, at: direction < 0 ? a.x : a.x + a.w, role: b.role };
    } else {
      const direction = by < a.y + a.h / 2 ? -1 : 1;
      const across = Math.min(a.x + a.w, Math.max(a.x, bx));
      edge = { axis: "y", direction, at: direction < 0 ? a.y : a.y + a.h, across, role: b.role };
    }
  }
  return edge;
}

export function eclipsePlacement(screens, option) {
  const lyrics = screens.find((s) => s.role === "lyrics");
  if (flowOn(screens, option)) {
    const neighbours = screens.filter((s) => s !== lyrics);
    const edges = neighbours.flatMap((s) => {
      const edge = sharedEdge(lyrics, s);
      return edge ? [{ ...edge, role: s.role }] : [];
    });
    const edge = edges.find((edge) => edge.role === "space") || edges[0] || nearestEdge(lyrics, neighbours);
    const centre = edge.at + edge.direction * lyrics.w * (edge.role === "space" ? 0.12 : -0.16);
    const radius = lyrics.h * 0.22;
    if (edge.axis === "y") return { x: edge.across, y: centre, radius };
    return { x: centre, y: lyrics.y + lyrics.h * 0.42, radius };
  }
  const space = screens.find((s) => s.role === "space");
  if (space) return { x: space.x + space.w * 0.5, y: space.y + space.h * 0.5, radius: space.h * 0.22 };
  return { x: lyrics.x + lyrics.w * 0.5, y: lyrics.y + lyrics.h * 0.36, radius: lyrics.h * 0.16 };
}
