// Where things in the rendered room land on the screen. Pure. The room was rendered by a level
// pinhole camera (no tilt, only lens shift), so a point (x, y, z) in metres is on plate pixel
//   X0 + S * (x - cx) / (y - cy),  Y0 - S * (z - cz) / (y - cy)
// and scene.js carries those six numbers for each layout.

// Upright screens get the room arranged for them; everything else the wide one.
export function layoutFor(width, height) {
  return width / height < 0.95 ? "portrait" : "landscape";
}

// How the plate sits on a width x height screen: the whole safe area shows, the plate always
// covers the screen, and the safe area is centred as far as the plate reaches.
export function placePlate(scene, width, height) {
  const [sx, sy, sw, sh] = scene.safe;
  const scale = Math.max(Math.min(width / sw, height / sh), width / scene.width, height / scene.height);
  const along = (size, plate, start, length) => {
    const at = size / 2 - (start + length / 2) * scale;
    return Math.min(0, Math.max(size - plate * scale, at));
  };
  return { scale, x: along(width, scene.width, sx, sw), y: along(height, scene.height, sy, sh), width, height };
}

export function project({ camera: c }, [x, y, z]) {
  const depth = y - c.cy;
  return [c.X0 + c.S * (x - c.cx) / depth, c.Y0 - c.S * (z - c.cz) / depth];
}

// The same projection as a column-major matrix from metres to clip space.
export function clipMatrix({ camera: c }, place) {
  const ax = 2 * place.scale * c.S / place.width, bx = 2 * (place.scale * c.X0 + place.x) / place.width - 1;
  const ay = 2 * place.scale * c.S / place.height, by = 1 - 2 * (place.scale * c.Y0 + place.y) / place.height;
  return new Float32Array([
    ax, 0, 0, 0,
    bx, by, 0, 1,
    0, ay, 0, 0,
    -ax * c.cx - bx * c.cy, -ay * c.cz - by * c.cy, 0, -c.cy,
  ]);
}

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };

// A sleeve's pose: its centre, and unit vectors to its right and up its face.
export function standPose(scene) {
  const [tl, tr, br, bl] = scene.sleeve;
  return { center: mix(mix(tl, br, .5), mix(tr, bl, .5), .5), right: unit(add(tr, tl, -1)), up: unit(add(tl, bl, -1)) };
}

// The pose of the sleeve `level` places up the pile (0 is the first on the room's plain one).
// Each lies a little askew, always the same way for the same `seed`.
export function pilePose(scene, level, seed) {
  const { center, thickness, rotationDeg } = scene.pile;
  const wobble = (n) => (((seed >>> n) & 255) / 255 - .5) * 2;
  const angle = (rotationDeg + wobble(0) * 9) * Math.PI / 180;
  return {
    center: [center[0] + wobble(8) * .011, center[1] + wobble(16) * .011, center[2] + (level + 1) * thickness],
    right: [Math.cos(angle), Math.sin(angle), 0],
    up: [-Math.sin(angle), Math.cos(angle), 0],
  };
}

// Between two poses, lifted on the way: how a sleeve is carried from the stand to the pile.
export function carry(from, to, t, lift = .16) {
  const right = unit(mix(from.right, to.right, t));
  const lean = mix(from.up, to.up, t);
  const center = mix(from.center, to.center, t);
  center[2] += lift * Math.sin(Math.PI * t);
  return { center, right, up: unit(add(lean, right, -dot(lean, right))) };
}

// Top left, top right, bottom right, bottom left. grow: extra size around it, in metres.
export function corners({ center, right, up }, size, grow = 0) {
  const h = size / 2 + grow;
  return [[-h, h], [h, h], [h, -h], [-h, -h]].map(([r, u]) => add(add(center, right, r), up, u));
}

// The edges of a sleeve lying flat that face the camera, each as a quad `thickness` deep.
export function frontEdges(scene, pose, size, thickness) {
  const c = scene.camera, top = corners(pose, size), out = [];
  const down = (p) => [p[0], p[1], p[2] - thickness];
  const normals = [pose.up, pose.right, pose.up.map((v) => -v), pose.right.map((v) => -v)];
  for (let i = 0; i < 4; i++) {
    const a = top[i], b = top[(i + 1) % 4];
    if (dot(normals[i], add([c.cx, c.cy, c.cz], a, -1)) > 0) out.push([a, b, down(b), down(a)]);
  }
  return out;
}

export const easeCarry = (t) => (t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
