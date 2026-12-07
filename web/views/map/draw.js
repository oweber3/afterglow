// Painting the Map style: the walk on the ground, then the banner and the arrival card.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - MapScene.drawWalk / drawRoute / drawPins / drawPuck / drawChrome /
//                            drawBanner / drawWord / drawDetail / drawArrival, Pin.shape,
//                            Metrics.keepsClear (the full-display mask)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Stanza's arrows and its map-pin glyph are Apple SF Symbols. No Apple asset is used or copied
// here: the four arrows and the pin are drawn as plain geometry of our own (a shaft and a head, a
// balloon on a point), at the source's sizes and places.
//
// Everything is drawn in map points; the caller sets the canvas transform to the device pixels.

import { ROUTE, PUCK, PIN, PAINT, formatDistance } from "./scene.js";

const SYSTEM = '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif';
// The style's own typeface: the system's, as the source uses (docs/STYLES.md: "System font, its
// own colours"). Exported so the banner is measured in exactly the font it is painted in.
export const font = (weight, px) => `${weight} ${px}px ${SYSTEM}`;

// Metrics.keepsClear: whole-display mode thins the map out top and bottom, where the lock screen
// keeps its clock and buttons. Only the map is thinned; the banner carries the lyric.
export const KEEPS_CLEAR = Object.freeze([
  [0.14, 0], [0.14, 0.174], [1, 0.28], [1, 0.82], [0.22, 0.89], [0.22, 1],
]);

// A rounded rectangle path (SwiftUI's continuous corners are a squircle; a circle is close).
export function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

// The full-display mask: fade the map out at the top and bottom of the screen (destination-in).
export function maskKeepsClear(ctx, width, height) {
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  for (const [opacity, at] of KEEPS_CLEAR) gradient.addColorStop(at, `rgba(0,0,0,${opacity})`);
  ctx.save();
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

function disc(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, radius), 0, Math.PI * 2);
}

function run(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}

// ---- the walk: route, pins, puck ---------------------------------------------------------------

export function drawWalk(ctx, scene) {
  if (!scene.camera) return;
  const unit = scene.layout.unit;
  ctx.save();
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
  ctx.miterLimit = 2.5;

  // the leg ahead, faint until it has been announced
  if (scene.route.ahead.length && scene.route.alpha > 0.004) {
    ctx.strokeStyle = `rgba(140,194,255,${(ROUTE.aheadOpacity * scene.route.alpha).toFixed(3)})`;
    ctx.lineWidth = ROUTE.aheadWidth * unit;
    for (const points of scene.route.ahead) run(ctx, points);
  }

  // the trail: a dark casing and the route over it, for every leg walked so far
  if (scene.route.trail.length) {
    ctx.strokeStyle = PAINT.casing;
    ctx.lineWidth = ROUTE.casingWidth * unit;
    for (const points of scene.route.trail) run(ctx, points);
    ctx.strokeStyle = PAINT.route;
    ctx.lineWidth = ROUTE.routeWidth * unit;
    for (const points of scene.route.trail) run(ctx, points);
  }

  if (scene.streetLabels && scene.streetLabels.length) drawStreetLabels(ctx, scene.streetLabels, unit);

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const pin of scene.pins) drawPin(ctx, pin, unit, scene.pixelScale || 1);
  if (scene.ring) {
    ctx.strokeStyle = `rgba(255,255,255,${scene.ring.alpha.toFixed(3)})`;
    ctx.lineWidth = scene.ring.width;
    ctx.beginPath();
    ctx.ellipse(scene.ring.x, scene.ring.y, scene.ring.radius, scene.ring.radius * scene.ring.flatten, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (scene.puck) drawPuck(ctx, scene.puck, unit, scene.pixelScale || 1);
  ctx.restore();
}

// The streets named after the lyric, painted on the route they turn onto: the grid's street names'
// own size, spacing and colours, a little stronger and over the route, which would hide a name
// painted beneath it (city.js leaves the grid's names off these stretches).
function drawStreetLabels(ctx, labels, unit) {
  const size = Math.max(7, 10.5 * unit);
  ctx.save();
  ctx.font = font(700, size.toFixed(2));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(size * 0.1).toFixed(2)}px`;
  ctx.lineWidth = Math.max(2, size * 0.28);
  ctx.lineJoin = "round";
  for (const label of labels) {
    if (!(label.alpha > 0.004)) continue;
    ctx.save();
    ctx.translate(label.x, label.y);
    ctx.rotate(label.angle);
    // the grid's street-name colours (city.js), stronger
    ctx.strokeStyle = `rgba(16,22,33,${(0.85 * label.alpha).toFixed(3)})`;
    ctx.fillStyle = `rgba(226,235,248,${(0.95 * label.alpha).toFixed(3)})`;
    ctx.strokeText(label.name, 0, 0);
    ctx.fillText(label.name, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

function drawPuck(ctx, puck, unit, pixelScale) {
  ctx.fillStyle = `rgba(10,133,255,${PUCK.haloOpacity})`;
  disc(ctx, puck.x, puck.y, puck.halo);
  ctx.fill();
  ctx.save();
  ctx.shadowColor = `rgba(0,0,0,${PUCK.shadowOpacity})`;
  ctx.shadowBlur = PUCK.shadowRadius * unit * pixelScale;
  ctx.shadowOffsetY = PUCK.shadowY * unit * pixelScale;
  ctx.fillStyle = "#ffffff";
  disc(ctx, puck.x, puck.y, puck.disc);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = PAINT.route;
  disc(ctx, puck.x, puck.y, puck.core);
  ctx.fill();
}

// Pin.shape: a balloon on a point. The tip sits on the spot; the balloon is `size` across.
// The tip and the balloon wind the same way, so filling both as one path unions them.
function pinPath(ctx, size) {
  ctx.beginPath();
  ctx.moveTo(0.2 * size, -0.37 * size);
  ctx.lineTo(0, 0);
  ctx.lineTo(-0.2 * size, -0.37 * size);
  ctx.closePath();
  ctx.moveTo(-0.5 * size, -0.8 * size);
  ctx.arc(0, -0.8 * size, 0.5 * size, Math.PI, 0, false);
  ctx.arc(0, -0.8 * size, 0.5 * size, 0, Math.PI, false);
  ctx.closePath();
}

function drawPin(ctx, pin, unit, pixelScale) {
  if (!(pin.scale > 0) || !(pin.opacity > 0)) return;
  const size = PIN.size;
  const scale = unit * pin.scale;
  ctx.save();
  ctx.globalAlpha = pin.opacity;
  ctx.translate(pin.x, pin.y);
  ctx.scale(scale, scale);

  // the shadow the pin throws on the ground, before the pin is lifted by its hop
  ctx.fillStyle = `rgba(0,0,0,${PIN.groundShadowOpacity})`;
  ctx.beginPath();
  ctx.ellipse(PIN.groundShadow.x + PIN.groundShadow.w / 2, PIN.groundShadow.y + PIN.groundShadow.h / 2,
    PIN.groundShadow.w / 2, PIN.groundShadow.h / 2, 0, 0, Math.PI * 2);
  ctx.fill();

  if (pin.lift) ctx.translate(0, -pin.lift / scale);
  ctx.save();
  ctx.shadowColor = `rgba(0,0,0,${PIN.shadowOpacity})`;
  ctx.shadowBlur = PIN.shadowRadius * scale * pixelScale;
  ctx.shadowOffsetY = PIN.shadowY * scale * pixelScale;
  pinPath(ctx, size);
  ctx.fillStyle = PAINT.pin;
  ctx.fill();
  ctx.restore();

  // gloss over the top of the balloon
  ctx.save();
  pinPath(ctx, size);
  ctx.clip();
  const gloss = ctx.createLinearGradient(0, PIN.glossTop, 0, PIN.glossBottom);
  gloss.addColorStop(0, `rgba(255,255,255,${PIN.glossOpacity})`);
  gloss.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gloss;
  ctx.fillRect(-size, -1.4 * size, 2 * size, 1.4 * size);
  ctx.restore();

  // the glyph in the balloon: a small pin, drawn rather than taken from a symbol font
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(0, PIN.glyphY, PIN.glyphSize * 0.29, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-PIN.glyphSize * 0.16, PIN.glyphY + PIN.glyphSize * 0.2);
  ctx.lineTo(0, PIN.glyphY + PIN.glyphSize * 0.62);
  ctx.lineTo(PIN.glyphSize * 0.16, PIN.glyphY + PIN.glyphSize * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PAINT.pin;
  ctx.beginPath();
  ctx.arc(0, PIN.glyphY, PIN.glyphSize * 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---- the turn arrows ---------------------------------------------------------------------------

// The four turn arrows of the banner, drawn at the source's 30-unit size: a shaft and a head.
function drawArrow(ctx, kind, size) {
  const half = size / 2;
  const stroke = size * 0.115;
  const head = size * 0.34;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = stroke;
  const shaft = (from, to) => {
    ctx.beginPath();
    ctx.moveTo(from[0] * half, from[1] * half);
    ctx.lineTo(to[0] * half, to[1] * half);
    ctx.stroke();
  };
  // the head is a triangle pointing up, turned by `angle` and set at (x, y), in half units
  const arrowHead = (x, y, angle) => {
    ctx.save();
    ctx.translate(x * half, y * half);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -head / 2);
    ctx.lineTo(head * 0.62, head / 2);
    ctx.lineTo(-head * 0.62, head / 2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  if (kind === "up") {
    shaft([0, 0.62], [0, -0.24]);
    arrowHead(0, -0.5, 0);
  } else if (kind === "up-left" || kind === "up-right") {
    const side = kind === "up-left" ? -1 : 1;
    ctx.save();
    ctx.rotate((side * Math.PI) / 4);
    shaft([0, 0.62], [0, -0.26]);
    arrowHead(0, -0.52, 0);
    ctx.restore();
  } else if (kind === "turn-left" || kind === "turn-right") {
    const towards = kind === "turn-right" ? 1 : -1;
    shaft([-towards * 0.34, 0.66], [-towards * 0.34, -0.04]);
    shaft([-towards * 0.34, -0.04], [towards * 0.2, -0.04]);
    arrowHead(towards * 0.36, -0.04, (towards * Math.PI) / 2);
  } else {
    const towards = kind === "uturn-right" ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(-towards * 0.3 * half, 0.62 * half);
    ctx.lineTo(-towards * 0.3 * half, -0.05 * half);
    ctx.quadraticCurveTo(-towards * 0.3 * half, -0.42 * half, 0, -0.42 * half);
    ctx.quadraticCurveTo(towards * 0.3 * half, -0.42 * half, towards * 0.3 * half, -0.05 * half);
    ctx.stroke();
    shaft([towards * 0.3, -0.05], [towards * 0.3, 0.16]);
    arrowHead(towards * 0.3, 0.34, Math.PI);
  }
  ctx.restore();
}

function fitText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

// A card is a fill and a hairline, nothing else (MapScene.drawCard); the shadow in the source
// belongs to map's window, not to the cards.
function drawCard(ctx, card, corner, unit) {
  roundedRect(ctx, card.x, card.y, card.w, card.h, corner);
  ctx.fillStyle = PAINT.card;
  ctx.fill();
  ctx.strokeStyle = PAINT.hairline;
  ctx.lineWidth = Math.max(0.6, PAINT.hairlineWidth * unit);
  roundedRect(ctx, card.x, card.y, card.w, card.h, corner);
  ctx.stroke();
}

export function drawChrome(ctx, scene) {
  const unit = scene.layout.unit;
  if (scene.banner) drawBanner(ctx, scene, unit);
  if (scene.arrival) drawArrivalCard(ctx, scene, unit);
}

function drawBanner(ctx, scene, unit) {
  const banner = scene.banner;
  drawCard(ctx, banner.card, banner.corner, unit);
  ctx.save();
  ctx.translate(banner.arrow.x, banner.arrow.y);
  drawArrow(ctx, banner.arrow.kind, banner.arrow.size);
  ctx.restore();

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const word of banner.words) {
    if (!(word.alpha > 0.004)) continue;
    ctx.save();
    ctx.globalAlpha = word.alpha;
    ctx.translate(word.x, word.y + word.lift);
    ctx.scale(word.scale, word.scale);
    ctx.rotate(word.rotate);
    ctx.font = font(700, word.size);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(word.text, 0, 0);
    ctx.restore();
  }
  ctx.restore();

  // the distance to the next turn, then the street it leads onto
  const detail = banner.detail;
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const middle = detail.y + detail.height / 2;
  ctx.font = font(600, detail.size);
  ctx.fillStyle = "#ffffff";
  const distance = formatDistance(detail.distance, scene.metric);
  ctx.fillText(distance, detail.x, middle);
  const taken = ctx.measureText(distance).width + detail.space;
  const room = Math.max(0, detail.width - taken);
  if (room > detail.size) {
    ctx.beginPath();
    ctx.rect(detail.x + taken, detail.y, room, detail.height);
    ctx.clip();
    ctx.fillStyle = PAINT.caption;
    ctx.fillText(fitText(ctx, detail.street, room), detail.x + taken, middle);
  }
  ctx.restore();
}

function drawArrivalCard(ctx, scene, unit) {
  const arrival = scene.arrival;
  const card = arrival.card;
  drawCard(ctx, card, arrival.corner, unit);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  arrival.columns.forEach((column, index) => {
    const x = card.x + (card.w * (index + 0.5)) / arrival.columns.length;
    ctx.font = font(700, arrival.valueSize);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(column.value, x, card.y + arrival.valueY);
    ctx.font = font(500, arrival.captionSize);
    ctx.fillStyle = PAINT.caption;
    ctx.fillText(column.caption, x, card.y + arrival.captionY);
  });
  ctx.restore();
}
