// Liquid glass: a popover that grows out of the button that opens it, with frosted glass whose
// edges bend what is behind them like a thick lens.
//
//   <link rel="stylesheet" href=".../web/shared/liquid-glass.css">
//   <section class="lg-popover" popover>              (anchored to its button: position-anchor)
//     <div class="lg-content"> ...the panel, at a fixed width... </div>
//   </section>
//   import { liquidGlass } from ".../web/shared/liquid-glass.js";
//   const glass = liquidGlass(popover, trigger);
//   glass.setRefraction(quality === "full");   // plain frosted glass when false
//
// The panel starts as the button (same box, same corners) and springs out to its full size,
// always downward, rightward when it fits, else leftward (data-lg-h); it
// shrinks back into the button when it closes. The sizes animate in CSS (liquid-glass.css);
// this script only measures the button and picks the direction.
//
// Cost: the edge map is drawn once per panel size (a ResizeObserver on the content, which does
// not change while the panel animates), never per frame. The bending is an SVG filter in
// backdrop-filter, which Chromium (so Electron) supports; elsewhere it is plain frosted glass.

const MAP_SCALE = 0.5; // the edge map is drawn at half resolution and stretched; it is a smooth field
const MARGIN = 8;      // gap kept between the panel and the window's edges

// Pure: the displacement map for a rounded rectangle, as RGBA bytes. Near the rim each pixel
// points inward along the edge normal (R = x, G = y, 128 = no shift), easing to none in the flat
// middle, so the backdrop is pulled in and magnified at the edges like a lens. w, h, r in pixels.
export function edgeMap(w, h, r) {
  const W = Math.max(2, Math.round(w)), H = Math.max(2, Math.round(h));
  const R = Math.max(0, Math.min(r, W / 2, H / 2));
  const bevel = Math.max(1, Math.min(7 + Math.min(W, H) * 0.08, Math.min(W, H) / 2));
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5 - W / 2, py = y + 0.5 - H / 2;
      const qx = Math.abs(px) - (W / 2 - R), qy = Math.abs(py) - (H / 2 - R);
      let nx, ny, dist;
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy) || 1;
        nx = qx / l; ny = qy / l; dist = R - l;
      } else if (qx > qy) { nx = 1; ny = 0; dist = R - qx; } else { nx = 0; ny = 1; dist = R - qy; }
      nx *= Math.sign(px) || 1; ny *= Math.sign(py) || 1;
      const t = Math.min(1, Math.max(0, 1 - dist / bevel));
      const k = t * t * (3 - 2 * t);
      const i = (y * W + x) * 4;
      data[i] = 128 - nx * k * 127;
      data[i + 1] = 128 - ny * k * 127;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

// Pure: how the panel opens from its button. It always drops down; a panel taller than the room
// below gets maxHeight (its content scrolls). Rightward when it fits, else leftward if there is
// more room that way. trigger: a DOMRect-like box; size: the panel's full { width, height };
// view: the window's { width, height }.
export function placement(trigger, size, view, margin = MARGIN) {
  const below = view.height - trigger.top - margin;
  const right = view.width - trigger.left - margin;
  const left = trigger.right - margin;
  const h = size.width <= right || right >= left ? "right" : "left";
  return { v: "down", h, maxHeight: size.height > below ? Math.max(0, Math.floor(below)) : null };
}

let filterCount = 0;
const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function makeFilter() {
  const id = `lg-filter-${++filterCount}`;
  const svg = svgEl("svg", { width: "0", height: "0", "aria-hidden": "true", class: "lg-defs" });
  const filter = svgEl("filter", { id, x: "0", y: "0", width: "100%", height: "100%", "color-interpolation-filters": "sRGB" });
  const image = svgEl("feImage", { x: "0", y: "0", preserveAspectRatio: "none", result: "map" });
  // Chromium drops the CSS functions that follow a url() in backdrop-filter, so the frost lives
  // in the filter too: the same blur, saturation and dimming as --ag-liquid-glass-backdrop.
  const blur = svgEl("feGaussianBlur", { in: "SourceGraphic", stdDeviation: "14", edgeMode: "duplicate", result: "frost" });
  const bend = svgEl("feDisplacementMap", { in: "frost", in2: "map", scale: "36", xChannelSelector: "R", yChannelSelector: "G", result: "bent" });
  const saturate = svgEl("feColorMatrix", { in: "bent", type: "saturate", values: "1.6", result: "rich" });
  const dim = svgEl("feComponentTransfer", { in: "rich" });
  for (const c of ["feFuncR", "feFuncG", "feFuncB"]) dim.append(svgEl(c, { type: "linear", slope: "0.9" }));
  filter.append(image, blur, bend, saturate, dim);
  svg.append(filter);
  document.body.append(svg);
  return { id, image };
}

export function liquidGlass(popover, trigger) {
  const content = popover.querySelector(".lg-content") || popover;
  const { id, image } = makeFilter();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  let refract = true;
  let drawn = "";

  const radius = (el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
  const openRadius = () => parseFloat(getComputedStyle(popover).getPropertyValue("--lg-radius")) || 22;

  function drawMap() {
    if (!refract || !popover.matches(":popover-open")) return;
    const w = content.offsetWidth, h = content.offsetHeight, r = openRadius();
    const key = `${w}x${h}r${r}`;
    if (!w || !h || key === drawn) return;
    drawn = key;
    const map = edgeMap(w * MAP_SCALE, h * MAP_SCALE, r * MAP_SCALE);
    canvas.width = map.width;
    canvas.height = map.height;
    ctx.putImageData(new ImageData(map.data, map.width, map.height), 0, 0);
    image.setAttribute("href", canvas.toDataURL());
    image.setAttribute("width", String(w));
    image.setAttribute("height", String(h));
  }

  function applyRefraction() {
    if (refract) popover.style.setProperty("--lg-refract", `url(#${id})`);
    else popover.style.removeProperty("--lg-refract");
    popover.classList.toggle("lg-plain", !refract);
  }

  // While the panel grows or shrinks it frosts with the plain (compositor) blur; the edge bending
  // re-renders the backdrop through an SVG filter every frame, so it only joins once still.
  let settle = null;
  function moving() {
    popover.classList.add("lg-moving");
    clearTimeout(settle);
    settle = setTimeout(() => popover.classList.remove("lg-moving"), 900);
  }

  // The contents changing size while open (a section folding out): plain frost while it moves,
  // and the edge map drawn once, for the size it settles at.
  let mapTimer = null;
  new ResizeObserver(() => {
    if (!popover.matches(":popover-open")) return;
    moving();
    clearTimeout(mapTimer);
    mapTimer = setTimeout(drawMap, 150);
  }).observe(content);

  // Never taller than the room below its button: past that the contents scroll. Always capped (not
  // only when it starts too tall), so contents that grow later stay inside the window too.
  function fit() {
    const where = placement(trigger.getBoundingClientRect(), { width: content.offsetWidth, height: Infinity }, { width: innerWidth, height: innerHeight });
    content.style.maxHeight = `${where.maxHeight}px`;
    content.style.overflowY = "auto";
    return where;
  }

  // Before it shows: start as the button.
  popover.addEventListener("beforetoggle", (e) => {
    moving();
    if (e.newState !== "open") return;
    const t = trigger.getBoundingClientRect();
    popover.style.setProperty("--lg-from-w", `${Math.round(t.width)}px`);
    popover.style.setProperty("--lg-from-h", `${Math.round(t.height)}px`);
    // A pill's radius is "999px"; start from the radius it actually shows (half its height), or
    // the corners stay fully round while the panel grows.
    popover.style.setProperty("--lg-from-r", `${Math.round(Math.min(radius(trigger), t.height / 2))}px`);
  });

  // Once shown (still the button's size, so a change of direction can't jump): measure the full
  // panel, pick the side and cap its height to the room below.
  popover.addEventListener("toggle", (e) => {
    if (e.newState !== "open") return;
    popover.dataset.lgH = fit().h;
    drawMap();
  });

  // Close like a menu: a click on the title area (data-lg-close) or where the button sits, as
  // well as outside (the popover's own light dismiss). A click into an iframe (a live preview)
  // never reaches this document, so the window losing focus to one closes it too.
  popover.addEventListener("click", (e) => {
    if (e.target.closest("button, input, select, textarea, a, label")) return;
    const t = trigger.getBoundingClientRect();
    const onButton = e.clientX >= t.left && e.clientX <= t.right && e.clientY >= t.top && e.clientY <= t.bottom;
    if (onButton || e.target.closest("[data-lg-close]")) popover.hidePopover();
  });
  addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement?.tagName === "IFRAME" && popover.matches(":popover-open")) popover.hidePopover();
    }, 0);
  });

  // The window resized while open: the room below and to the sides changed.
  addEventListener("resize", () => {
    if (popover.matches(":popover-open")) popover.dataset.lgH = fit().h;
  });

  applyRefraction();
  return {
    // The page changed the contents' height while open: keep them inside the window.
    refit() {
      if (popover.matches(":popover-open")) fit();
    },
    setRefraction(on) {
      if (refract === (on !== false)) return;
      refract = on !== false;
      drawn = "";
      applyRefraction();
      drawMap();
    },
  };
}
