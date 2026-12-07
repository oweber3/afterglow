// Painting the Map style: the walk on the ground, then the banner and the arrival card.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - MapScene.drawWalk / drawRoute / drawPins / drawPuck / drawChrome /
//                            drawBanner / drawWord / drawDetail / drawArrival, Pin.shape,
//                            Metrics.keepsClear (the full-display mask)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Stanza's arrows and its map-pin glyph are Apple SF Symbols. No Apple asset is used or copied
// here: the four arrows are drawn as plain geometry of our own (a shaft and a head), and the end
// pin is a beacon of our own (a diamond on a stem), at the source's sizes and places.
//
// The colours are not the source's either (Apple's blue puck and red pin, iOS's cards): every one
// comes from scene.look (look.js), the song's cover and Afterglow's tokens. The puck is an eclipse,
// a dark disc with the accent glowing round its rim, after the Afterglow mark.
//
// Everything is drawn in map points; the caller sets the canvas transform to the device pixels.

import { ROUTE, PUCK, PIN, PAINT, formatDistance } from "./scene.js";
import { NEUTRAL_LOOK, cssRgba, font, uiFont } from "./look.js";

// The banner and the cards are measured in exactly the font they are painted in (lyrics_font).
export { font };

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
  const look = scene.look || NEUTRAL_LOOK;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // the leg ahead, faint until it has been announced
  if (scene.route.ahead.length && scene.route.alpha > 0.004) {
    ctx.strokeStyle = cssRgba(look.c.ahead, ROUTE.aheadOpacity * scene.route.alpha);
    ctx.lineWidth = ROUTE.aheadWidth * unit;
    for (const points of scene.route.ahead) run(ctx, points);
  }

  // the trail: a dark casing and the route over it, for every leg walked so far
  if (scene.route.trail.length) {
    ctx.strokeStyle = look.css.casing;
    ctx.lineWidth = ROUTE.casingWidth * unit;
    for (const points of scene.route.trail) run(ctx, points);
    ctx.strokeStyle = look.css.accent;
    ctx.lineWidth = ROUTE.routeWidth * unit;
    for (const points of scene.route.trail) run(ctx, points);
  }

  if (scene.streetLabels && scene.streetLabels.length) drawStreetLabels(ctx, scene.streetLabels, unit, look);

  for (const pin of scene.pins) drawPin(ctx, pin, unit, scene.pixelScale || 1, look);
  if (scene.ring) {
    ctx.strokeStyle = cssRgba(look.c.accent, scene.ring.alpha);
    ctx.lineWidth = scene.ring.width;
    ctx.beginPath();
    ctx.ellipse(scene.ring.x, scene.ring.y, scene.ring.radius, scene.ring.radius * scene.ring.flatten, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (scene.puck) drawPuck(ctx, scene.puck, unit, scene.pixelScale || 1, look);
  ctx.restore();
}

// The streets named after the lyric, painted on the route they turn onto: the grid's street names'
// own size, spacing and colours, a little stronger and over the route, which would hide a name
// painted beneath it (city.js leaves the grid's names off these stretches).
function drawStreetLabels(ctx, labels, unit, look) {
  const size = Math.max(7, 10.5 * unit);
  ctx.save();
  ctx.font = uiFont(700, size.toFixed(2));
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
    ctx.strokeStyle = cssRgba(look.c.labelHalo, 0.85 * label.alpha);
    ctx.fillStyle = cssRgba(look.c.labelFill, 0.95 * label.alpha);
    ctx.strokeText(label.name, 0, 0);
    ctx.fillText(label.name, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

// The walker: an eclipse. The accent glows round a dark disc that sits a little up and to the left
// of centre, so the glow is a crescent that is fullest at the lower right.
function drawPuck(ctx, puck, unit, pixelScale, look) {
  const theme = look.theme;
  const halo = ctx.createRadialGradient(puck.x, puck.y, puck.disc * 0.5, puck.x, puck.y, puck.halo);
  halo.addColorStop(0, cssRgba(look.c.accent, PUCK.haloOpacity * 1.6));
  halo.addColorStop(1, cssRgba(look.c.accent, 0));
  ctx.fillStyle = halo;
  disc(ctx, puck.x, puck.y, puck.halo);
  ctx.fill();
  ctx.save();
  ctx.shadowColor = cssRgba(theme.black.rgb, PUCK.shadowOpacity);
  ctx.shadowBlur = PUCK.shadowRadius * unit * pixelScale;
  ctx.shadowOffsetY = PUCK.shadowY * unit * pixelScale;
  ctx.fillStyle = look.css.accent;
  disc(ctx, puck.x, puck.y, puck.disc);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = theme.ink.css;
  const bite = puck.core * 0.22;
  disc(ctx, puck.x - bite, puck.y - bite, puck.core);
  ctx.fill();
}

// The end pin: a beacon. The tip sits on the spot; a short stem carries a rounded diamond. The
// stem and the diamond wind the same way, so filling both as one path unions them.
function pinPath(ctx, size) {
  const stem = PIN.stemWidth * size;
  roundedRect(ctx, -stem / 2, -PIN.stemHeight * size, stem, PIN.stemHeight * size, stem / 2);
  ctx.save();
  ctx.translate(0, PIN.headY * size);
  ctx.rotate(Math.PI / 4);
  const half = PIN.headHalf * size;
  roundedRect(ctx, -half, -half, half * 2, half * 2, PIN.headRound * size);
  ctx.restore();
}

function drawPin(ctx, pin, unit, pixelScale, look) {
  if (!(pin.scale > 0) || !(pin.opacity > 0)) return;
  const size = PIN.size;
  const scale = unit * pin.scale;
  const black = look.theme.black.rgb;
  ctx.save();
  ctx.globalAlpha = pin.opacity;
  ctx.translate(pin.x, pin.y);
  ctx.scale(scale, scale);

  // the shadow the pin throws on the ground, before the pin is lifted by its hop
  ctx.fillStyle = cssRgba(black, PIN.groundShadowOpacity);
  ctx.beginPath();
  ctx.ellipse(PIN.groundShadow.x + PIN.groundShadow.w / 2, PIN.groundShadow.y + PIN.groundShadow.h / 2,
    PIN.groundShadow.w / 2, PIN.groundShadow.h / 2, 0, 0, Math.PI * 2);
  ctx.fill();

  if (pin.lift) ctx.translate(0, -pin.lift / scale);
  ctx.save();
  ctx.shadowColor = cssRgba(black, PIN.shadowOpacity);
  ctx.shadowBlur = PIN.shadowRadius * scale * pixelScale;
  ctx.shadowOffsetY = PIN.shadowY * scale * pixelScale;
  pinPath(ctx, size);
  ctx.fillStyle = look.css.accent;
  ctx.fill();
  ctx.restore();

  // a soft light over the top of the diamond
  ctx.save();
  pinPath(ctx, size);
  ctx.clip();
  const top = (PIN.headY - PIN.headHalf * Math.SQRT2) * size;
  const gloss = ctx.createLinearGradient(0, top, 0, PIN.headY * size);
  gloss.addColorStop(0, cssRgba(look.theme.text.rgb, PIN.glossOpacity));
  gloss.addColorStop(1, cssRgba(look.theme.text.rgb, 0));
  ctx.fillStyle = gloss;
  ctx.fillRect(-size, top, 2 * size, size);
  ctx.restore();

  // the lens in the diamond: the dark of the eclipse, with a glint of the accent in it
  ctx.fillStyle = look.theme.ink.css;
  ctx.beginPath();
  ctx.arc(0, PIN.headY * size, PIN.lensRadius * size, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = look.css.accent;
  ctx.beginPath();
  ctx.arc(PIN.lensRadius * size * 0.3, PIN.headY * size + PIN.lensRadius * size * 0.3, PIN.lensRadius * size * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---- the turn arrows ---------------------------------------------------------------------------

// The four turn arrows of the banner, drawn at the source's 30-unit size: a shaft and a head.
function drawArrow(ctx, kind, size, colour) {
  const half = size / 2;
  const stroke = size * 0.115;
  const head = size * 0.34;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = colour;
  ctx.fillStyle = colour;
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

// A card is Afterglow's glass, as far as a canvas can draw it: a darker, more opaque fill than a
// bar (the map is busy behind it; there is no blur to calm it), tinted a little by the cover, a
// faint sheen over the top third, the shared hairline and a lit top edge.
function drawCard(ctx, card, corner, unit, look) {
  const theme = look.theme;
  roundedRect(ctx, card.x, card.y, card.w, card.h, corner);
  ctx.fillStyle = look.css.card;
  ctx.fill();

  ctx.save();
  roundedRect(ctx, card.x, card.y, card.w, card.h, corner);
  ctx.clip();
  const sheen = ctx.createLinearGradient(0, card.y, 0, card.y + card.h * 0.38);
  sheen.addColorStop(0, theme.sheen.css);
  sheen.addColorStop(1, cssRgba(theme.sheen.rgb, 0));
  ctx.fillStyle = sheen;
  ctx.fillRect(card.x, card.y, card.w, card.h * 0.38);
  ctx.restore();

  const hairline = Math.max(0.6, PAINT.hairlineWidth * unit);
  ctx.strokeStyle = theme.line.css;
  ctx.lineWidth = hairline;
  roundedRect(ctx, card.x, card.y, card.w, card.h, corner);
  ctx.stroke();

  const inset = Math.min(corner, card.w / 2);
  ctx.strokeStyle = theme.rim.css;
  ctx.lineWidth = hairline;
  ctx.beginPath();
  ctx.moveTo(card.x + inset, card.y + hairline / 2);
  ctx.lineTo(card.x + card.w - inset, card.y + hairline / 2);
  ctx.stroke();
}

export function drawChrome(ctx, scene) {
  const unit = scene.layout.unit;
  const look = scene.look || NEUTRAL_LOOK;
  if (scene.banner) drawBanner(ctx, scene, unit, look);
  if (scene.arrival) drawArrivalCard(ctx, scene, unit, look);
}

function drawBanner(ctx, scene, unit, look) {
  const banner = scene.banner;
  drawCard(ctx, banner.card, banner.corner, unit, look);
  ctx.save();
  ctx.translate(banner.arrow.x, banner.arrow.y);
  drawArrow(ctx, banner.arrow.kind, banner.arrow.size, look.css.accent);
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
    ctx.fillStyle = look.theme.text.css;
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
  ctx.fillStyle = look.theme.text.css;
  const distance = formatDistance(detail.distance, scene.metric);
  ctx.fillText(distance, detail.x, middle);
  const taken = ctx.measureText(distance).width + detail.space;
  const room = Math.max(0, detail.width - taken);
  if (room > detail.size) {
    ctx.beginPath();
    ctx.rect(detail.x + taken, detail.y, room, detail.height);
    ctx.clip();
    ctx.fillStyle = look.theme.caption.css;
    ctx.fillText(fitText(ctx, detail.street, room), detail.x + taken, middle);
  }
  ctx.restore();
}

function drawArrivalCard(ctx, scene, unit, look) {
  const arrival = scene.arrival;
  const card = arrival.card;
  drawCard(ctx, card, arrival.corner, unit, look);
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  arrival.columns.forEach((column, index) => {
    const x = card.x + (card.w * (index + 0.5)) / arrival.columns.length;
    ctx.font = font(700, arrival.valueSize);
    ctx.fillStyle = look.theme.text.css;
    ctx.fillText(column.value, x, card.y + arrival.valueY);
    ctx.font = font(500, arrival.captionSize);
    ctx.fillStyle = look.theme.caption.css;
    ctx.fillText(column.caption, x, card.y + arrival.captionY);
  });
  ctx.restore();
}
