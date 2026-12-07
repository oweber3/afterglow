const VERTEX = `
attribute vec2 aPosition;
void main() { gl_Position = vec4(aPosition, 0., 1.); }
`;

const FRAGMENT = `
precision highp float;
uniform vec2 uResolution;
uniform vec4 uScreen;
uniform vec3 uEclipse;
uniform vec3 uDeep, uMain, uLight, uDisc;
uniform float uTime, uPulse;
uniform sampler2D uNoise;

// The looping texture holds soft clouds and finer filaments in two channels.
// Reading them avoids running several octaves of procedural noise per pixel.
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  vec2 pixel = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
  vec2 world = uScreen.xy + pixel / uResolution * uScreen.zw;
  vec2 d = (world - uEclipse.xy) / uEclipse.z;
  float dist = length(d);
  float aa = max(uScreen.w / uResolution.y / uEclipse.z, .0015);

  // Use the same space coordinates, noise seed, and song time on every monitor.
  vec2 xy = world * .00023;
  vec2 drift = vec2(uTime * .002, -uTime * .0011);
  vec2 warp = texture2D(uNoise, xy * .45 + drift).rg - .5;
  vec2 clouds = texture2D(uNoise, xy + warp * .32 - drift * .65).rg;
  float nebula = smoothstep(.22, .78, clouds.x + (clouds.y - .5) * .56);
  vec3 colour = uDeep * (.42 + nebula * .65) + uMain * (.20 * nebula * nebula);

  vec2 cells = world / 42.;
  vec2 cell = floor(cells);
  float seed = hash(cell);
  if (seed > .93) {
    vec2 point = .18 + vec2(hash(cell + 8.), hash(cell - 21.)) * .64;
    float size = mix(.018, .046, hash(cell + 3.));
    float star = 1. - smoothstep(size * .27, size, length(fract(cells) - point));
    colour += mix(uLight, vec3(.86, .90, 1.), .7) * star * (.3 + .37 * hash(cell + 16.));
  }

  // In ring coordinates the major axis climbs to the right. The back half
  // is eclipsed by the disc; the lower, near half is drawn again over it.
  vec2 tilt = vec2(.976 * d.x - .218 * d.y, .218 * d.x + .976 * d.y);
  vec2 ring = tilt * vec2(.35, 2.15);
  float radius = length(ring);
  vec2 stream = ring / max(radius, .01);
  float streak = texture2D(uNoise, stream * .17 + radius * vec2(.017, .051)
                           + uTime * vec2(.004, -.006)).g;
  float offset = radius - 1.08 + (streak - .5) * .09;
  float veil = 1. - smoothstep(.02, .68, abs(offset));
  float band = 1. - smoothstep(.015, .23, abs(offset));
  float thread = 1. - smoothstep(.014, .066 + aa, abs(offset - (streak - .5) * .36));
  float density = .40 + .80 * streak;
  float nearSide = smoothstep(-aa, aa, tilt.y);
  float rimDistance = abs(dist - 1.);
  float openSky = smoothstep(1. - aa, 1. + aa, dist);
  float corona = 1. - smoothstep(0., .033 + aa, rimDistance);
  float air = 1. - smoothstep(0., .22, rimDistance);
  float halo = 1. - smoothstep(0., 2.7, max(dist - 1., 0.));
  colour += uMain * (.13 * halo * halo + .19 * air) * (1. + .65 * uPulse);
  colour = mix(uDisc, colour, openSky);
  float filament = 1. - smoothstep(.004, .027 + aa, abs(offset + .23 + streak * .08));
  vec3 ringLight = uMain * (veil * veil * .36 + filament * .14)
    + uLight * (band * .47 + thread * .21);
  colour += ringLight * density * mix(openSky, 1., nearSide) * (1. + .63 * uPulse);
  colour += uLight * corona * (.75 + .45 * uPulse) * (.81 + .19 * (1. - nearSide));
  gl_FragColor = vec4(colour, 1.);
}
`;

// A repeatable tile for every window, channel 0 for the nebula and 1 for
// ring filaments. This work happens only on setup / context recovery.
function noiseTile(size) {
  let seed = 91249;
  function grid(side) {
    const samples = new Float32Array(side * side);
    for (let i = 0; i < samples.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      samples[i] = seed / 4294967296;
    }
    return { side, samples };
  }
  function sample({ side, samples }, x, y) {
    const u = x * side / size, v = y * side / size;
    const i = Math.floor(u), j = Math.floor(v);
    const p = u - i, q = v - j;
    const a = p * p * (3 - 2 * p), b = q * q * (3 - 2 * q);
    const nx = (i + 1) % side, ny = (j + 1) % side;
    const top = samples[j * side + i] * (1 - a) + samples[j * side + nx] * a;
    const bottom = samples[ny * side + i] * (1 - a) + samples[ny * side + nx] * a;
    return top * (1 - b) + bottom * b;
  }
  const broad = grid(4), middle = grid(9), fine = grid(21), threads = grid(37);
  const pixels = new Uint8Array(size * size * 4);
  let i = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      pixels[i] = 255 * (.52 * sample(broad, x, y) + .30 * sample(middle, x, y) + .18 * sample(fine, x, y));
      pixels[i + 1] = 255 * (.40 * sample(middle, x, y) + .36 * sample(fine, x, y) + .24 * sample(threads, x, y));
      i += 4;
    }
  }
  return pixels;
}

function shader(gl, type, source) {
  const result = gl.createShader(type);
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (gl.getShaderParameter(result, gl.COMPILE_STATUS)) return result;
  gl.deleteShader(result);
  return null;
}

function setup(gl) {
  const vertex = shader(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (vertex) gl.attachShader(program, vertex);
  if (fragment) gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (vertex) gl.deleteShader(vertex);
  if (fragment) gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "aPosition");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  const size = 256;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseTile(size));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const u = {};
  for (const key of ["Resolution", "Screen", "Eclipse", "Deep", "Main", "Light", "Disc", "Time", "Pulse"]) {
    u[key] = gl.getUniformLocation(program, "u" + key);
  }
  return u;
}

export function createSpace(canvas, disc, refresh) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false });
  let u = gl && setup(gl);
  canvas.hidden = !u;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    u = null;
    canvas.hidden = true;
    refresh();
  });
  canvas.addEventListener("webglcontextrestored", () => {
    u = setup(gl);
    canvas.hidden = !u;
    refresh();
  });

  return {
    get ready() { return !!u; },
    place(width, height, screen, eclipse) {
      if (!u) return;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.uniform2f(u.Resolution, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.uniform4f(u.Screen, screen.x, screen.y, screen.w, screen.h);
      gl.uniform3f(u.Eclipse, eclipse.x, eclipse.y, eclipse.radius);
      gl.uniform3f(u.Disc, disc[0], disc[1], disc[2]);
    },
    draw(time, pulse, colours) {
      if (!u) return;
      gl.uniform1f(u.Time, time);
      gl.uniform1f(u.Pulse, pulse);
      gl.uniform3f(u.Deep, colours[0], colours[1], colours[2]);
      gl.uniform3f(u.Main, colours[3], colours[4], colours[5]);
      gl.uniform3f(u.Light, colours[6], colours[7], colours[8]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
