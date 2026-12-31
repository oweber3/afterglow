// Draws the room with the live covers in it (WebGL 2). The room is a picture rendered beforehand
// (room/); the covers, the record's label and the pile are placed in it with the camera it was
// rendered with, and take their light from it: the picture has a blank white sleeve and label
// where they go, so multiplying a cover by it lights the cover the way the room does.
import { clipMatrix, corners, frontEdges, pilePose, standPose } from "./geometry.js";

const SIZE = 0.315;              // a 12-inch sleeve, in metres
const STAND_PX = 1024, PILE_PX = 512;

const VERTEX = `#version 300 es
uniform mat4 camera; uniform vec3 corner[4];
uniform float cardZ;       // the height the light over the pile was rendered at
out vec2 uv; out vec4 over;
const vec2 at[4] = vec2[](vec2(0, 0), vec2(1, 0), vec2(0, 1), vec2(1, 1));
void main() {
  uv = at[gl_VertexID];
  vec3 p = corner[gl_VertexID == 2 ? 3 : gl_VertexID == 3 ? 2 : gl_VertexID];
  gl_Position = camera * vec4(p, 1);
  over = camera * vec4(p.xy, cardZ, 1);
}`;
const FULL = `#version 300 es
const vec2 at[4] = vec2[](vec2(-1, 1), vec2(1, 1), vec2(-1, -1), vec2(1, -1));
void main() { gl_Position = vec4(at[gl_VertexID], 0, 1); }`;
const HEAD = `#version 300 es
precision highp float;
uniform vec4 plate;        // screen pixel -> plate uv: scale xy, offset zw
uniform float screen;      // canvas height
out vec4 colour;
vec2 roomUv() { return vec2(gl_FragCoord.x, screen - gl_FragCoord.y) * plate.xy + plate.zw; }
// Breaks up the banding of 8-bit gradients on a big, dim wall.
float grain() { return (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255.; }
`;
// The light over the pile falls straight down: however high a sleeve lies, it takes the light of its
// spot on the desk, not of whatever is behind it on the screen.
const PILE_LIGHT = `in vec2 uv; in vec4 over;
uniform sampler2D pileLight; uniform float wide;
vec3 pileAt() {
  vec2 px = vec2(over.x / over.w * .5 + .5, .5 - over.y / over.w * .5) * vec2(wide, screen);
  return texture(pileLight, px * plate.xy + plate.zw).rgb;
}
`;
const ROOM = HEAD + `uniform sampler2D room;
void main() { colour = vec4(texture(room, roomUv()).rgb + grain(), 1); }`;
// share: how much of the light comes from the stand's blank sleeve, the light over the pile and the
// open room. Lamp light tints a cover less to the eye than to a camera, so part of its colour goes.
const SLEEVE = HEAD + PILE_LIGHT + `uniform sampler2D room, art, before;
uniform vec3 share; uniform float grow, blend, alpha;
void main() {
  vec2 p = (uv - .5) * (1. + grow) + .5;
  vec2 edge = min(p, 1. - p) / max(fwidth(p), 1e-5);
  // A pixel over the edge, so none of the blank sleeve in the picture shows round the cover.
  float cover = clamp(min(edge.x, edge.y) + 1.5, 0., 1.);
  vec2 q = clamp(p, 0., 1.);
  vec2 at = roomUv();
  vec3 light = texture(room, at).rgb * share.x + pileAt() * share.y + vec3(.62, .52, .43) * share.z;
  light = mix(light, vec3(dot(light, vec3(.2126, .7152, .0722))), .3) * 1.06;
  vec3 ink = mix(texture(before, q).rgb, texture(art, q).rgb, blend);
  colour = vec4(ink * light + grain(), 1) * cover * alpha;
}`;
const EDGE = HEAD + PILE_LIGHT + `uniform float alpha;
void main() {
  colour = vec4(pileAt() * vec3(.86, .80, .72) * mix(.8, .42, uv.y), 1) * alpha;
}`;
const SHADOW = HEAD + `in vec2 uv;
uniform float strength, soft;    // soft: the blurred rim, as a share of the quad
void main() {
  vec2 d = min(uv, 1. - uv) / soft;
  vec2 s = smoothstep(0., 1., d);
  colour = vec4(vec3(.05, .02, .01), 1) * s.x * s.y * strength;
}`;
// The label turns; the vinyl's own light stays where the room put it, with a faint unevenness that
// turns with the record. The tonearm is brighter than the vinyl, which keeps that off it.
const RECORD = HEAD + `in vec2 uv;
uniform sampler2D room, art, before;
uniform float turn, blend, label, spindle, tip;
void main() {
  vec2 p = (uv - .5) * 2.;
  float r = length(p), w = fwidth(r);
  vec3 light = texture(room, roomUv()).rgb;
  float a = atan(p.y, p.x) - turn;
  float inside = clamp((label - r) / w + 1., 0., 1.);
  // The spindle stands up through the label, so the room's own picture of it stays: a short bar
  // from the middle back to where its tip hides the label.
  float bar = length(p - vec2(0, clamp(p.y, -tip, 0.)));
  inside *= clamp((bar - spindle) / w + .5, 0., 1.);
  vec2 q = vec2(cos(a), sin(a)) * r / label * .5 + .5;
  vec3 ink = mix(texture(before, q).rgb, texture(art, q).rgb, blend);
  vec3 lit = mix(light, vec3(dot(light, vec3(.2126, .7152, .0722))), .3) * 1.06;
  float vinyl = clamp((1. - r) / w, 0., 1.) * (1. - smoothstep(.16, .3, dot(light, vec3(.3333))));
  float uneven = sin(a) * .06 + sin(a * 3. + r * 5.) * .035 + sin(a * 7. - r * 9.) * .02;
  vec3 disc = light * (1. + uneven * vinyl);
  colour = vec4(mix(disc, ink * lit, inside) + grain(), 1) * clamp((1. - r) / w + .5, 0., 1.);
}`;

function build(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(gl.getProgramInfoLog(program) || "Vinyl's shaders did not link");
  }
  const at = {};
  for (const [, names] of (vertex + fragment).matchAll(/uniform \w+ ([^;]+);/g)) {
    for (const name of names.split(",")) {
      const plain = name.trim().replace(/\[\d+\]$/, "");
      at[plain] = gl.getUniformLocation(program, plain);
    }
  }
  return { program, at };
}

// A cover cut square and scaled down, so a huge picture costs no more than any other.
function squared(image, px) {
  const side = Math.min(image.naturalWidth, image.naturalHeight) || px;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, (image.naturalWidth - side) / 2 || 0, (image.naturalHeight - side) / 2 || 0, side, side, 0, 0, px, px);
  return canvas;
}

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`could not load ${url}`));
    image.src = url;
  });
}

// Returns null where there is no WebGL 2: the page then shows the plain room behind the canvas.
export function createStage(canvas, { onRestore = () => {} } = {}) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: "low-power" });
  if (!gl) return null;
  let programs, blank, room = null, pileLight = null;
  let scene = null, place = null, camera = null, plate = null;

  function texture(source, mipmaps) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, source);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([236, 230, 220]));
    if (mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      const more = gl.getExtension("EXT_texture_filter_anisotropic");
      if (more) gl.texParameterf(gl.TEXTURE_2D, more.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    }
    return t;
  }

  function setup() {
    programs = {
      room: build(gl, FULL, ROOM), sleeve: build(gl, VERTEX, SLEEVE), edge: build(gl, VERTEX, EDGE),
      shadow: build(gl, VERTEX, SHADOW), record: build(gl, VERTEX, RECORD),
    };
    blank = texture(null, false);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  setup();
  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => { room = pileLight = null; setup(); onRestore(); });

  function use(name, quad, textures = {}) {
    const { program, at } = programs[name];
    gl.useProgram(program);
    gl.uniform4fv(at.plate, plate);
    gl.uniform1f(at.screen, canvas.height);
    if (quad) {
      gl.uniformMatrix4fv(at.camera, false, camera);
      gl.uniform3fv(at.corner, quad.flat());
      gl.uniform1f(at.cardZ, scene.pile.cardZ ?? scene.pile.center[2]);
      gl.uniform1f(at.wide, canvas.width);
    }
    let unit = 0;
    for (const [key, value] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, value || blank);
      gl.uniform1i(at[key], unit++);
    }
    return at;
  }
  const draw = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  function sleeve(pose, art, { share, before = art, blend = 1, alpha = 1 }) {
    const grow = .02;
    const at = use("sleeve", corners(pose, SIZE, SIZE * grow / 2), { room, pileLight, art, before });
    gl.uniform3fv(at.share, share);
    gl.uniform1f(at.grow, grow);
    gl.uniform1f(at.blend, blend);
    gl.uniform1f(at.alpha, alpha);
    draw();
  }

  // A soft shadow on whatever lies `below` a sleeve, thrown away from the lamp at the right.
  function shadow(pose, below, spread, strength) {
    const center = [pose.center[0] - spread * .55, pose.center[1] - spread * .35, below];
    const at = use("shadow", corners({ ...pose, center }, SIZE, spread));
    gl.uniform1f(at.strength, strength);
    gl.uniform1f(at.soft, 2 * spread / (SIZE + 2 * spread));
    draw();
  }

  function edges(pose, alpha) {
    for (const quad of frontEdges(scene, pose, SIZE, scene.pile.thickness)) {
      const at = use("edge", quad, { pileLight });
      gl.uniform1f(at.alpha, alpha);
      draw();
    }
  }

  function record(state) {
    const { center, radius, labelRadius, spindleRadius, spindleHeight = 0 } = scene.record;
    const c = scene.camera, over = c.cz - center[2] - spindleHeight;
    const flat = { center, right: [1, 0, 0], up: [0, 1, 0] };
    const at = use("record", corners(flat, radius * 2), { room, art: state.art, before: state.before });
    gl.uniform1f(at.turn, state.turn);
    gl.uniform1f(at.blend, state.blend);
    gl.uniform1f(at.label, labelRadius / radius);
    gl.uniform1f(at.spindle, spindleRadius * 1.15 / radius);
    gl.uniform1f(at.tip, spindleHeight * (center[1] - c.cy) / over / radius);
    draw();
  }

  return {
    get ready() { return !!room; },
    // Pictures of the room for a layout: its plate and the light over its pile.
    setRoom(plateImage, lightImage) {
      gl.deleteTexture(room);
      gl.deleteTexture(pileLight);
      room = texture(plateImage, true);
      pileLight = texture(lightImage, false);
    },
    resize(width, height, dpr, nextScene, nextPlace) {
      const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      scene = nextScene;
      place = nextPlace;
      camera = clipMatrix(scene, place);
      const k = width / w / place.scale;
      plate = new Float32Array([k / scene.width, k / scene.height, -place.x / place.scale / scene.width, -place.y / place.scale / scene.height]);
      gl.viewport(0, 0, w, h);
    },
    cover: (image, big) => texture(squared(image, big ? STAND_PX : PILE_PX), true),
    forget: (t) => { if (t) gl.deleteTexture(t); },
    // state: {art, before, blend, turn, pile: [{art, seed, alpha}], flying: {art, pose, t} | null}
    // only: "record" repaints just the turning record.
    draw(state, only) {
      if (!room || !scene) return;
      if (only === "record") { record(state); return; }
      gl.disable(gl.BLEND);
      use("room", null, { room });
      draw();
      gl.enable(gl.BLEND);
      record(state);

      sleeve(standPose(scene), state.art, { share: [1, 0, 0], before: state.before, blend: state.standBlend });

      const { center, thickness } = scene.pile;
      const base = pilePose(scene, -1, 0x808080);
      const high = state.pile.length * thickness;
      // The taller the pile, the wider the shadow it adds to the plain sleeve's own on the desk.
      if (high) shadow(base, center[2] - thickness, .012 + high * .9, Math.min(.55, .2 + high * 6));
      state.pile.forEach((entry, i) => {
        const pose = pilePose(scene, i, entry.seed);
        shadow(pose, pose.center[2] - thickness, .009, .5 * entry.alpha);
        edges(pose, entry.alpha);
        sleeve(pose, entry.art, { share: [0, 1, 0], alpha: entry.alpha });
      });

      if (state.flying) {
        const { pose, t, art } = state.flying;
        const land = Math.max(0, (t - .55) / .45), leave = Math.max(0, 1 - t / .3);
        const top = center[2] + high;
        const gap = Math.max(0, pose.center[2] - top);
        if (land > 0) shadow(pose, top, .009 + gap * .35, .5 * land / (1 + gap * 14));
        if (t > .97) edges(pose, 1);
        sleeve(pose, art, { share: [leave, land, Math.max(0, 1 - leave - land)] });
      }
    },
  };
}
