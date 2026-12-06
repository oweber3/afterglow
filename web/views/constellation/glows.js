const BUCKET = 32;
const MAX_SIDE = 1024;
const MAX_SPRITES = 16;
const PROFILES = {
  halo: [[0, 0.2], [1, 0]],
  current: [[0, 0.52], [1, 0]],
  flash: [[0, 0.85], [0.4, 0.3], [1, 0]],
};

export function starGlowSize(radius, dpr, scale) {
  const side = Math.ceil(radius * 2 * dpr / BUCKET) * BUCKET;
  return Math.max(BUCKET, Math.min(MAX_SIDE, side)) * scale;
}

export function createStarGlows(doc = globalThis.document) {
  const sprites = new Map();
  return (ctx, profile, color, x, y, radius, dpr, scale) => {
    const side = starGlowSize(radius, dpr, scale);
    const key = `${profile}|${color}|${side}`;
    let sprite = sprites.get(key);
    if (!sprite) {
      sprite = doc.createElement("canvas");
      sprite.width = sprite.height = side;
      const c = sprite.getContext("2d");
      const mid = side / 2;
      const g = c.createRadialGradient(mid, mid, 0, mid, mid, mid);
      const rgb = parseInt(color.slice(1), 16);
      for (const [stop, alpha] of PROFILES[profile]) {
        g.addColorStop(stop, `rgba(${rgb >> 16},${(rgb >> 8) & 255},${rgb & 255},${alpha})`);
      }
      c.fillStyle = g;
      c.fillRect(0, 0, side, side);
      if (sprites.size === MAX_SPRITES) sprites.delete(sprites.keys().next().value);
      sprites.set(key, sprite);
    }
    // Bucket the source resolution only. The destination radius and position are continuous.
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  };
}
