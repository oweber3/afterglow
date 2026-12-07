// The Map style's stage: where the map sits on the page and how one frame is painted onto a canvas.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - MapSceneView: the rounded window (Metrics.windowCorner, windowStroke,
//                            strokeOpacity, shadowOpacity, shadowRadius, shadowY), the two framings
//                            (Metrics.designWidth / designHeight / bandFit, displayMargin,
//                            Metrics.focus), Metrics.keepsClear, and the view's own .opacity
//   Sources/OverlayView.swift - Layout.bandTop / bandHeight (the lyric band the window sits in)
//   Sources/MapTour.swift  - MapLook (the stills the camera is solved from)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Stanza draws the Map into a real window (874 x 468 design units, rounded, hairlined, shadowed)
// or, with Whole display on, across the whole screen. Afterglow's view is the screen, so:
//
//   * window mode keeps Stanza's window - same corner, hairline width and shadow, in the shared
//     line and black tokens - centred in
//     the lyric band, with the desktop's black around it;
//   * whole-display mode is the map across the viewport, thinned out at the top and bottom where
//     a lock screen keeps its clock and buttons (Metrics.keepsClear). The chrome is never masked,
//     so the lyric stays readable.
//
// The source's view ends in .opacity(scene.presence), which multiplies everything the style drew:
// the map, the chrome, the pins, the cards and the window's shadow. The last pass here is the same
// idea - a destination-in fill of the whole canvas - because a child drawn with an alpha of its own
// (a popping word, a fading pin) would otherwise outdraw the view's own fade.
//
// Drawing works in map points, like every other module here; the context is transformed to device
// pixels once, so a point is a CSS pixel. Pure apart from the context it paints into, so
// tests/test_stanza_map.mjs can run it against a stand-in canvas.

import { createLayout } from "./camera.js";
import { paintCity } from "./city.js";
import { NEUTRAL_LOOK, cssRgba } from "./look.js";
import { drawChrome, drawWalk, maskKeepsClear, roundedRect } from "./draw.js";

// Layout.bandTop / bandHeight: the band the lyrics live in.
export const BAND = Object.freeze({ top: 0.28, height: 0.56 });

// LyricStyle.footprint for .map: a style that is large by nature is drawn smaller, so every style
// fills about the same box at the same Size.
export const FOOTPRINT = 0.69;

// Metrics: the window's own frame, in design units (the shadow, as in SwiftUI, in points).
export const FRAME = Object.freeze({
  corner: 36,
  stroke: 0.6,
  shadowOpacity: 0.4,
  shadowRadius: 18,
  shadowY: 6,
});

// MapLayout for a viewport. `scale` is Size times the footprint; whole-display mode ignores it, as
// the source does, and scales only its text (the banner reads settings.textScale itself).
export function stageLayout({ width, height, fillsDisplay = false, tilted = true, scale = 1 }) {
  return createLayout({
    width,
    height,
    band: height * BAND.height,
    fillsDisplay,
    tilted,
    scale,
  });
}

// Where the map's own drawing area goes, in map points. The window is centred in the lyric band;
// whole-display mode is the viewport itself.
export function stageRect(layout, viewport) {
  if (layout.fillsDisplay) return { x0: 0, y0: 0, x1: viewport.width, y1: viewport.height };
  const width = layout.size.width;
  const height = layout.size.height;
  const x = (viewport.width - width) / 2;
  const y = viewport.height * (BAND.top + BAND.height / 2) - height / 2;
  return { x0: x, y0: y, x1: x + width, y1: y + height };
}

// The ground, or the look's flat ground colour while there is no road to place the streets with.
function paintGround(ctx, scene, layout, rect) {
  const look = scene.look || NEUTRAL_LOOK;
  if (scene.camera) {
    paintCity(ctx, scene.camera, rect, layout.unit, look, scene.streetLabels);
    return;
  }
  ctx.fillStyle = look.css.ground;
  ctx.fillRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
}

// Multiply the whole canvas by the view's presence (SwiftUI's .opacity on the style's view).
function fadeStage(ctx, width, height, presence, dpr) {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  ctx.globalAlpha = presence;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

// Paint one frame of the style. `viewport` is {width, height, dpr} in CSS pixels; the context is
// cleared first, so a frame with nothing to show (presence 0) leaves the page empty. Returns
// whether anything was drawn.
export function paintStage(ctx, { scene, layout, viewport }) {
  const dpr = viewport.dpr || 1;
  const width = viewport.width;
  const height = viewport.height;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const presence = Math.min(1, Math.max(0, scene.presence ?? 0));
  if (!(presence > 0.002)) return false; // Metrics.hiddenBelow: the view is dropped

  if (layout.fillsDisplay) {
    // The map, then the keepsClear mask over it alone, then the chrome.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    paintGround(ctx, scene, layout, { x0: 0, y0: 0, x1: width, y1: height });
    drawWalk(ctx, scene);
    ctx.restore();

    maskKeepsClear(ctx, width, height);
    drawChrome(ctx, scene);

    if (presence < 1) fadeStage(ctx, width, height, presence, dpr);
    return true;
  }

  const rect = stageRect(layout, viewport);
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const radius = Math.min(FRAME.corner * layout.unit, Math.min(w, h) / 2);

  // The window's shadow, under the map (SwiftUI's .shadow on the clipped map draws its silhouette).
  ctx.save();
  const theme = (scene.look || NEUTRAL_LOOK).theme;
  ctx.shadowColor = cssRgba(theme.black.rgb, FRAME.shadowOpacity);
  ctx.shadowBlur = FRAME.shadowRadius * dpr; // the canvas shadow is in device pixels
  ctx.shadowOffsetY = FRAME.shadowY * dpr;
  ctx.fillStyle = theme.black.css;
  roundedRect(ctx, rect.x0, rect.y0, w, h, radius);
  ctx.fill();
  ctx.restore();

  // The map and the chrome, clipped to the window, then the hairline over them, inside the edge
  // as SwiftUI's strokeBorder draws it.
  ctx.save();
  roundedRect(ctx, rect.x0, rect.y0, w, h, radius);
  ctx.clip();
  ctx.translate(rect.x0, rect.y0);
  paintGround(ctx, scene, layout, { x0: 0, y0: 0, x1: w, y1: h });
  drawWalk(ctx, scene);
  drawChrome(ctx, scene);
  ctx.strokeStyle = theme.lineStrong.css;
  ctx.lineWidth = Math.max(1, FRAME.stroke * layout.unit) * 2;
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.stroke();
  ctx.restore();

  if (presence < 1) fadeStage(ctx, width, height, presence, dpr);
  return true;
}
