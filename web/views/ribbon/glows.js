const BUCKET = 16;
const MAX_SIDE = 512;
const MAX_SPRITES = 12;

export function ribbonGlowSize(radius, scale) {
  const side = Math.ceil(radius * 2 / BUCKET) * BUCKET;
  return Math.max(BUCKET, Math.min(MAX_SIDE, side)) * scale;
}

export function createRibbonGlow(doc = globalThis.document) {
  const sprites = new Map();
  let color;
  return (ctx, rgb, x, y, radius, alpha, scale) => {
    if (rgb !== color) { sprites.clear(); color = rgb; }
    const side = ribbonGlowSize(radius, scale);
    let sprite = sprites.get(side);
    if (!sprite) {
      sprite = doc.createElement("canvas");
      sprite.width = sprite.height = side;
      const c = sprite.getContext("2d"), mid = side / 2;
      const g = c.createRadialGradient(mid, mid, 0, mid, mid, mid);
      g.addColorStop(0, `rgba(${rgb},1)`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = g;
      c.fillRect(0, 0, side, side);
      if (sprites.size === MAX_SPRITES) sprites.delete(sprites.keys().next().value);
      sprites.set(side, sprite);
    }
    const previous = ctx.globalAlpha;
    ctx.globalAlpha = previous * alpha;
    ctx.drawImage(sprite, x - radius, y - radius, 2 * radius, 2 * radius);
    ctx.globalAlpha = previous;
  };
}
