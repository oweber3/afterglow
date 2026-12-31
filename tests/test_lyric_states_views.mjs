// Run: node --test tests/test_lyric_states_views.mjs
// The lyric states, run through the looks themselves: every test below boots the view's own module
// on a stand-in DOM (and canvas), built from the view's own index.html, feeds it the messages the
// backend would send, and runs its frames. Nothing here reads the source text: each assertion is
// about what the view did to the page.
//
// The owner's rule for every look: a look never goes blank. No lyrics, loading, idle and waiting for
// the connection each show one short status message (shared/lyricstatus.js); an instrumental is not
// "missing lyrics"; a gap between two lines shows the dots; untimed (plain) lyrics are drawn as text;
// and what is on screen is what a screen reader is told.
//
// AG32  a look stops saying "Waiting for Afterglow…" once the app connects, with no song playing
// AG33  no look is blank, in any state, with Kinetic's song card on or off, and the map does not
//       leave an empty page after its walk fades out
// AG34  untimed (plain) lyrics are drawn by every look that draws lines, and a plain lyric upgraded
//       to a synced one draws the new words
// Made-up lyrics only.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { LYRICS_LEAD_MS } from "../web/shared/client.js";   // the built-in lyric lead: live = song + 80 ms

// ---- a stand-in DOM, window and backend ---------------------------------------------------

function makeStyle() {
  const base = {
    setProperty(k, v) { base[k] = String(v); },
    getPropertyValue(k) { return base[k] === undefined ? "" : String(base[k]); },
    removeProperty(k) { delete base[k]; },
    get cssText() { return ""; },
    set cssText(_v) {},
  };
  return new Proxy(base, {
    get(t, k) { return k in t ? t[k] : ""; },
    set(t, k, v) { t[k] = v; return true; },
  });
}

// Every value set on a canvas context is recorded as well as every call: a filter, an alpha and a
// scale are how a painting moves, so a test can see them.
// save() and restore() keep the drawing state, as a canvas does: a view's alpha, filter and type
// carry from one frame to the next, so a look that sets one inside a save() must not still have it
// two frames later. (Without that, two frames that draw the same picture read as different ones.)
const KEPT_STATE = ["filter", "globalAlpha", "font", "fillStyle", "strokeStyle", "lineWidth",
  "textAlign", "textBaseline", "globalCompositeOperation", "shadowBlur", "shadowColor",
  "shadowOffsetX", "shadowOffsetY", "lineCap", "lineJoin", "miterLimit", "imageSmoothingEnabled",
  "imageSmoothingQuality", "lineDashOffset", "direction", "letterSpacing", "wordSpacing"];

function makeContext(ops) {
  const kept = [];   // the drawing state as save() left it, newest last
  let lineDash = [];
  const ctx = {
    canvas: null, filter: "", globalAlpha: 1, font: "", fillStyle: "", strokeStyle: "", lineWidth: 1,
    textAlign: "left", textBaseline: "alphabetic", globalCompositeOperation: "source-over",
    shadowBlur: 0, shadowColor: "", shadowOffsetX: 0, shadowOffsetY: 0, lineCap: "butt",
    lineJoin: "miter", miterLimit: 10, imageSmoothingEnabled: true, imageSmoothingQuality: "low",
    lineDashOffset: 0, direction: "ltr", letterSpacing: "0px", wordSpacing: "0px",
  };
  const methods = ["translate", "scale", "rotate", "setTransform", "resetTransform",
    "transform", "beginPath", "closePath", "moveTo", "lineTo", "arc", "arcTo", "ellipse", "rect",
    "roundRect", "clip", "fill", "stroke", "fillRect", "strokeRect", "clearRect", "fillText",
    "strokeText", "drawImage", "putImageData", "createLinearGradient", "createRadialGradient",
    "createConicGradient", "createPattern", "quadraticCurveTo", "bezierCurveTo", "measureText",
    "setLineDash", "getLineDash", "createImageData", "getImageData", "isPointInPath",
    "isPointInStroke", "scrollPathIntoView", "reset"];
  for (const name of methods) {
    ctx[name] = (...args) => {
      ops.push([name, ...args]);
      if (name === "setLineDash") { lineDash = Array.isArray(args[0]) ? [...args[0]] : []; return undefined; }
      if (name === "getLineDash") return [...lineDash];
      if (name === "measureText") {
        return { width: String(args[0] ?? "").length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 };
      }
      if (/^create(Linear|Radial|Conic)Gradient$/.test(name)) return { addColorStop() {} };
      if (name === "createPattern") return { setTransform() {} };
      if (name === "getImageData") return { data: new Uint8ClampedArray(4), width: 1, height: 1 };
      if (name === "createImageData") return { data: new Uint8ClampedArray(4), width: 1, height: 1 };
      return undefined;
    };
  }
  // The state goes back without being recorded: a restore() is the canvas putting a value back, not
  // the view setting one.
  ctx.save = () => {
    ops.push(["save"]);
    const snapshot = { __lineDash: [...lineDash] };
    for (const key of KEPT_STATE) snapshot[key] = ctx[key];
    kept.push(snapshot);
  };
  ctx.restore = () => {
    ops.push(["restore"]);
    const snapshot = kept.pop();
    if (snapshot) {
      lineDash = snapshot.__lineDash;
      for (const key of KEPT_STATE) ctx[key] = snapshot[key];
    }
  };
  return new Proxy(ctx, {
    set(target, key, value) {
      if (key in target) ops.push([`set:${String(key)}`, value]);
      target[key] = value;
      return true;
    },
  });
}

// WebGL, for the Eclipse view's space: everything it asks for exists and succeeds.
function makeGL(ops) {
  const target = {
    canvas: null, drawingBufferWidth: 1920, drawingBufferHeight: 1080,
    getShaderParameter: () => true, getProgramParameter: () => true,
    getShaderInfoLog: () => "", getProgramInfoLog: () => "",
    getAttribLocation: () => 0, getUniformLocation: () => ({}),
    getExtension: () => null, getParameter: () => 4096,
    getContextAttributes: () => ({ alpha: true, antialias: true }),
  };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (typeof key !== "string") return undefined;
      if (/^[A-Z0-9_]+$/.test(key)) return 1;
      t[key] = (...args) => {
        ops.push([`gl.${key}`, ...args]);
        if (/^create(Shader|Program|Buffer|Texture|Framebuffer|Renderbuffer|VertexArray|Query|Sampler)$/.test(key)) {
          return { __gl: key };
        }
        return undefined;
      };
      return t[key];
    },
  });
}

// A 2D path, as a canvas would take it: records its geometry so frame comparisons see Path2D differences.
class FakePath {
  constructor(d) {
    this.ops = d === undefined ? [] : [["d", String(d)]];
  }
  rect(...args) { this.ops.push(["rect", ...args]); }
  roundRect(...args) { this.ops.push(["roundRect", ...args]); }
  moveTo(...args) { this.ops.push(["moveTo", ...args]); }
  lineTo(...args) { this.ops.push(["lineTo", ...args]); }
  arc(...args) { this.ops.push(["arc", ...args]); }
  arcTo(...args) { this.ops.push(["arcTo", ...args]); }
  ellipse(...args) { this.ops.push(["ellipse", ...args]); }
  closePath() { this.ops.push(["closePath"]); }
  bezierCurveTo(...args) { this.ops.push(["bezierCurveTo", ...args]); }
  quadraticCurveTo(...args) { this.ops.push(["quadraticCurveTo", ...args]); }
  addPath(path, transform) { this.ops.push(["addPath", path, transform]); }
}

class El {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = String(tag || "div").toUpperCase();
    this.ownerDocument = doc || null;
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
    this.content = null;         // <template>: its children live here, not on the element
    this.attrs = new Map();
    this.textContent = "";
    this.innerHTML = "";
    this.dataset = {};
    this.classSet = new Set();
    this.listeners = new Map();
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.playState = "idle";
    this.width = 300;
    this.height = 150;
    this.offsetTop = 0;
    this.offsetLeft = 0;
    this.offsetWidth = 200;
    this.offsetHeight = 100;
    this.clientWidth = 1080;
    this.clientHeight = 1920;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 1920;
    this.scrollWidth = 1080;
    this.style = makeStyle();
    this.ops = [];
    const self = this;
    this.classList = {
      add: (...names) => { for (const n of names) if (n) self.classSet.add(n); },
      remove: (...names) => { for (const n of names) self.classSet.delete(n); },
      toggle: (name, on) => {
        const wanted = on === undefined ? !self.classSet.has(name) : !!on;
        if (wanted) self.classSet.add(name); else self.classSet.delete(name);
        return wanted;
      },
      contains: (name) => self.classSet.has(name),
      replace: (a, b) => { if (self.classSet.delete(a)) self.classSet.add(b); },
      item: (i) => [...self.classSet][i] ?? null,
      get length() { return self.classSet.size; },
      forEach: (fn) => self.classSet.forEach(fn),
      [Symbol.iterator]: () => self.classSet[Symbol.iterator](),
    };
  }

  get className() { return [...this.classSet].join(" "); }
  set className(value) { this.classSet = new Set(String(value || "").split(/\s+/).filter(Boolean)); }
  get id() { return this.attrs.get("id") || ""; }
  set id(value) { this.attrs.set("id", String(value)); }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get firstElementChild() { return this.children.find((child) => child.nodeType === 1) || null; }
  get childElementCount() { return this.children.filter((child) => child.nodeType === 1).length; }
  get isConnected() { return true; }
  get src() { return this.attrs.get("src") || ""; }
  set src(value) { this.attrs.set("src", String(value)); }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  append(...kids) {
    for (const kid of kids) {
      if (kid && typeof kid === "object") this.appendChild(kid);
      else this.appendChild({ nodeType: 3, textContent: String(kid), parentNode: null });
    }
  }

  prepend(...kids) {
    for (const kid of kids) {
      if (kid && typeof kid === "object") { this.children.unshift(kid); kid.parentNode = this; }
    }
  }

  insertBefore(child, before) {
    const at = before ? this.children.indexOf(before) : -1;
    if (at < 0) return this.appendChild(child);
    this.children.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild(child) {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    if (child) child.parentNode = null;
    return child;
  }

  replaceChildren(...kids) { this.children = []; for (const kid of kids) this.appendChild(kid); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }

  replaceWith(other) {
    if (!this.parentNode) return;
    const at = this.parentNode.children.indexOf(this);
    this.parentNode.children[at] = other;
    other.parentNode = this.parentNode;
    this.parentNode = null;
  }

  insertAdjacentHTML() {}
  insertAdjacentElement() {}

  cloneNode(deep) {
    const copy = new El(this.tagName, this.ownerDocument);
    copy.classSet = new Set(this.classSet);
    copy.attrs = new Map(this.attrs);
    copy.textContent = this.textContent;
    copy.hidden = this.hidden;
    if (this.content) copy.content = this.content.cloneNode(true);
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }

  contains(other) {
    if (other === this) return true;
    return this.children.some((child) => child.nodeType === 1 && child.contains(other));
  }

  matches(selector) { return selectAll(this.parentNode || this, selector).includes(this); }
  closest(selector) {
    const chain = parseChain(selector)[0];
    for (let node = this; node; node = node.parentNode) {
      if (node.nodeType === 1 && matchesChain(node, chain, chain.length - 1)) return node;
    }
    return null;
  }

  querySelector(selector) { return selectAll(this, selector)[0] || null; }
  querySelectorAll(selector) { return selectAll(this, selector); }
  getElementsByTagName(tag) { return selectAll(this, String(tag)); }
  getElementsByClassName(name) { return selectAll(this, `.${name}`); }

  getBoundingClientRect() {
    return {
      x: 0, y: 0, top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight,
      width: this.clientWidth, height: this.clientHeight,
    };
  }

  getContext(kind) {
    if (!this.__ctx) {
      this.ops = [];
      this.__ctx = String(kind).startsWith("webgl") ? makeGL(this.ops) : makeContext(this.ops);
      this.__ctx.canvas = this;
    }
    return this.__ctx;
  }

  toDataURL() { return "data:image/png;base64,"; }
  captureStream() { return {}; }
  play() { this.playState = "running"; return Promise.resolve(); }
  pause() { this.playState = "paused"; }
  load() {}
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === "hidden") this.hidden = true; }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); if (k === "hidden") this.hidden = false; }

  toggleAttribute(k, on) {
    const wanted = on === undefined ? !this.attrs.has(k) : !!on;
    if (wanted) this.setAttribute(k, ""); else this.removeAttribute(k);
    return wanted;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }

  dispatchEvent(event) {
    for (const fn of this.listeners.get(event && event.type) || []) fn.call(this, event);
    if (event && typeof this[`on${event.type}`] === "function") this[`on${event.type}`](event);
    return true;
  }

  animate() { return { cancel() {}, finished: Promise.resolve(), playState: "finished", onfinish: null }; }
  getAnimations() { return []; }
  focus() {}
  blur() {}
  click() { this.dispatchEvent({ type: "click", target: this }); }
  scrollTo() {}
  scrollBy() {}
  setPointerCapture() {}
  releasePointerCapture() {}
}

// ---- a small selector engine: tag, .class, #id, descendant and child (>), and lists --------

function parseChain(selector) {
  const tokens = String(selector).trim().replace(/\s*>\s*/g, " > ").split(/\s+/).filter(Boolean);
  const chain = [];
  let comb = " ";
  for (const token of tokens) {
    if (token === ">") { comb = ">"; continue; }
    chain.push({ simple: token, comb });
    comb = " ";
  }
  return chain;
}

function matchesSimple(el, simple) {
  if (!el || el.nodeType !== 1) return false;
  const parts = String(simple).replace(/([.#][-\w]+)/g, " $1").trim().split(/\s+/).filter(Boolean);
  for (const part of parts) {
    if (part === "*") continue;
    if (part.startsWith(".")) { if (!el.classSet.has(part.slice(1))) return false; }
    else if (part.startsWith("#")) { if (el.id !== part.slice(1)) return false; }
    else if (part.startsWith("[")) return false;                 // attribute selectors: not needed
    else if (part.startsWith(":")) continue;                     // pseudo-classes: ignored
    else if (el.tagName.toLowerCase() !== part.toLowerCase()) return false;
  }
  return true;
}

function matchesChain(el, chain, at) {
  if (at < 0) return true;
  if (!matchesSimple(el, chain[at].simple)) return false;
  if (at === 0) return true;
  if (chain[at].comb === ">") return matchesChain(el.parentNode, chain, at - 1);
  for (let node = el.parentNode; node; node = node.parentNode) {
    if (matchesChain(node, chain, at - 1)) return true;
  }
  return false;
}

function selectAll(root, selector) {
  const chains = String(selector).split(",").map(parseChain).filter((chain) => chain.length);
  const found = [];
  walk(root, (node) => {
    if (node.nodeType !== 1) return;
    for (const chain of chains) {
      if (matchesChain(node, chain, chain.length - 1)) { found.push(node); break; }
    }
  });
  return found;
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children || []) if (child) walk(child, visit);
}

// ---- the page: the view's own index.html, parsed into the stand-in DOM ---------------------

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "source", "track", "wbr"]);
const TAG_RE = /<!--[\s\S]*?-->|<\/([a-zA-Z][-\w:]*)\s*>|<([a-zA-Z][-\w:]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const ATTR_RE = /([-\w:]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function parsePage(doc, html) {
  const root = new El("#document", doc);
  const open = [{ el: root }];
  const re = new RegExp(TAG_RE.source, "g");
  let last = 0;
  let match;

  const addText = (text) => {
    if (!text || !text.trim()) return;
    const container = open[open.length - 1].el;
    container.appendChild({ nodeType: 3, textContent: text, parentNode: null });
  };

  while ((match = re.exec(html))) {
    addText(html.slice(last, match.index));
    last = re.lastIndex;
    if (match[0].startsWith("<!--")) continue;
    if (match[1]) {                                    // </tag>
      const name = match[1].toLowerCase();
      for (let i = open.length - 1; i > 0; i--) {
        if (open[i].el.tagName.toLowerCase() === name) { open.length = i; break; }
      }
      continue;
    }
    const tag = match[2].toLowerCase();
    const el = new El(tag, doc);
    for (const attr of (match[3] || "").matchAll(ATTR_RE)) {
      const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
      el.setAttribute(attr[1], value);
      if (attr[1] === "id") el.id = value;
      else if (attr[1] === "class") el.className = value;
    }
    open[open.length - 1].el.appendChild(el);
    if (tag === "template") {
      el.content = new El("#fragment", doc);
      open.push({ el: el.content });
      continue;
    }
    if (VOID_TAGS.has(tag) || match[4] === "/") continue;
    open.push({ el });
  }
  addText(html.slice(last));
  return root;
}

function createEnv({ search = "", width = 1080, height = 1920, page = "" } = {}) {
  const byId = new Map();
  const doc = {};
  const win = {};
  const frames = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  let nextFrame = 0;
  const body = new El("body", doc);
  const head = new El("head", doc);
  const documentElement = new El("html", doc);
  const createElement = (tag) => new El(tag, doc);

  if (page) {
    const pageRoot = parsePage(doc, page);
    const pageBody = selectAll(pageRoot, "body")[0];
    if (pageBody) {
      for (const child of [...pageBody.children]) body.appendChild(child);
      body.className = pageBody.className;
      for (const [k, v] of pageBody.attrs) body.attrs.set(k, v);
      for (const [k, v] of Object.entries(pageBody.dataset)) body.dataset[k] = v;
    }
    const pageHead = selectAll(pageRoot, "head")[0];
    if (pageHead) for (const child of [...pageHead.children]) head.appendChild(child);
  }

  const fonts = {
    add() {}, delete() {}, clear() {}, has() { return false; }, check() { return true; },
    load() { return Promise.resolve([]); }, ready: Promise.resolve([]),
    addEventListener() {}, removeEventListener() {}, forEach() {},
    values() { return [][Symbol.iterator](); }, get size() { return 0; },
  };

  const getElementById = (id) => {
    const found = selectAll(body, `#${id}`)[0];
    if (found) return found;
    if (byId.has(id)) return byId.get(id);
    const el = createElement("div");
    el.id = id;
    byId.set(id, el);
    body.appendChild(el);
    return el;
  };

  Object.assign(doc, {
    createElement,
    createElementNS: (_ns, tag) => createElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), parentNode: null }),
    createDocumentFragment: () => new El("#fragment", doc),
    createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ width: 0, height: 0 }) }),
    getElementById,
    querySelector: (selector) => selectAll(body, selector)[0] || null,
    querySelectorAll: (selector) => selectAll(body, selector),
    getElementsByTagName: (tag) => selectAll(body, tag),
    getElementsByClassName: (name) => selectAll(body, `.${name}`),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => docListeners.get(type)?.delete(fn),
    dispatchEvent: (event) => {
      for (const fn of docListeners.get(event && event.type) || []) fn(event);
      return true;
    },
    body, head, documentElement, fonts,
    visibilityState: "visible", hidden: false, readyState: "complete",
    activeElement: body, styleSheets: [], implementation: {},
    hasFocus: () => true,
    elementFromPoint: () => body,
    exitFullscreen: () => Promise.resolve(),
  });
  doc.defaultView = win;

  const matchMedia = () => ({
    matches: false, media: "", onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  const storage = {
    getItem() { return null; }, setItem() {}, removeItem() {}, clear() {},
    key() { return null; }, get length() { return 0; },
  };

  Object.assign(win, {
    document: doc,
    location: {
      search, href: `http://127.0.0.1:8123/view/${search}`, protocol: "http:", host: "127.0.0.1:8123",
      pathname: "/", origin: "http://127.0.0.1:8123",
    },
    innerWidth: width, innerHeight: height, outerWidth: width, outerHeight: height, devicePixelRatio: 2,
    matchMedia,
    requestAnimationFrame(fn) { const id = ++nextFrame; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => winListeners.get(type)?.delete(fn),
    dispatchEvent: (event) => {
      for (const fn of winListeners.get(event && event.type) || []) fn(event);
      return true;
    },
    getComputedStyle: (el) => (el && el.style) || makeStyle(),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: storage, sessionStorage: storage,
    performance: globalThis.performance,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    queueMicrotask: globalThis.queueMicrotask,
    fetch: () => Promise.reject(new Error("no network in this test")),
    Image: class {
      constructor() { this.onload = null; this.onerror = null; this.naturalWidth = 0; this.naturalHeight = 0; }
      set src(_v) { setTimeout(() => this.onerror && this.onerror(new Error("no image")), 0); }
    },
    Audio: class { play() { return Promise.resolve(); } pause() {} },
    AudioContext: class {
      constructor() { this.destination = {}; this.currentTime = 0; this.state = "running"; }
      createGain() { return { connect() {}, gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} } }; }
      createAnalyser() {
        return { connect() {}, fftSize: 2048, frequencyBinCount: 1024, getByteFrequencyData() {}, getByteTimeDomainData() {} };
      }
      createMediaElementSource() { return { connect() {} }; }
      createBufferSource() { return { connect() {}, start() {}, stop() {} }; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
      decodeAudioData() { return Promise.resolve({}); }
    },
    postMessage() {},
    scrollTo() {},
    open() { return null; },
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    HTMLElement: El, Element: El, Node: El, SVGElement: El,
    navigator: { userAgent: "node", platform: "Win32", maxTouchPoints: 0, language: "en", userAgentData: null },
    screen: { width, height, availWidth: width, availHeight: height },
  });
  win.parent = win;
  win.top = win;
  win.window = win;
  win.self = win;

  return {
    doc, win, body, head, documentElement, search,
    byId: getElementById,
    flush(at) {
      const batch = [...frames.values()];
      frames.clear();
      for (const fn of batch) fn(at);
      return batch.length;
    },
    get queued() { return frames.size; },
  };
}

const GLOBAL_NAMES = ["document", "window", "self", "location", "innerWidth", "innerHeight",
  "devicePixelRatio", "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
  "ResizeObserver", "IntersectionObserver", "MutationObserver", "localStorage", "sessionStorage", "fetch",
  "Image", "Audio", "AudioContext", "navigator", "screen", "CustomEvent", "Event", "HTMLElement",
  "Element", "Node", "SVGElement", "addEventListener", "removeEventListener", "dispatchEvent", "Path2D",
  "DOMMatrixReadOnly", "webkitRequestAnimationFrame"];

function installGlobals(env) {
  const saved = new Map();
  const values = {
    document: env.doc, window: env.win, self: env.win, location: env.win.location,
    innerWidth: env.win.innerWidth, innerHeight: env.win.innerHeight,
    devicePixelRatio: env.win.devicePixelRatio, matchMedia: env.win.matchMedia,
    requestAnimationFrame: env.win.requestAnimationFrame,
    cancelAnimationFrame: env.win.cancelAnimationFrame,
    getComputedStyle: env.win.getComputedStyle,
    ResizeObserver: env.win.ResizeObserver, IntersectionObserver: env.win.IntersectionObserver,
    MutationObserver: env.win.MutationObserver, localStorage: env.win.localStorage,
    sessionStorage: env.win.sessionStorage, fetch: env.win.fetch, Image: env.win.Image,
    Audio: env.win.Audio, AudioContext: env.win.AudioContext, navigator: env.win.navigator,
    screen: env.win.screen, CustomEvent: env.win.CustomEvent, Event: env.win.Event,
    HTMLElement: El, Element: El, Node: El, SVGElement: El,
    addEventListener: env.win.addEventListener, removeEventListener: env.win.removeEventListener,
    dispatchEvent: env.win.dispatchEvent, Path2D: FakePath,
    DOMMatrixReadOnly: class { constructor() { this.m42 = 0; } },
    webkitRequestAnimationFrame: env.win.requestAnimationFrame,
  };
  for (const name of GLOBAL_NAMES) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
  }
  return () => {
    for (const [name, desc] of saved) {
      try {
        if (desc) Object.defineProperty(globalThis, name, desc);
        else delete globalThis[name];
      } catch { /* frozen */ }
    }
  };
}

// The backend, as the client sees it: a socket the test opens, sends on and drops.
class FakeSocket {
  static all = [];
  static listening = false;
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    if (FakeSocket.listening) FakeSocket.all.push(this);
  }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; if (this.onclose) this.onclose(); }
  open() { this.readyState = 1; if (this.onopen) this.onopen(); }
  recv(message) { if (this.onmessage) this.onmessage({ data: JSON.stringify(message) }); }
}

let clock = 0;
let instances = 0;

/** Boot a view: its page, its module, the globals they want, and the socket it opens. */
async function boot(name, { search = "" } = {}) {
  FakeSocket.all = [];
  FakeSocket.listening = true;
  clock = 0;
  const page = readFileSync(new URL(`../web/views/${name}/index.html`, import.meta.url), "utf8");
  const env = createEnv({ search, page });
  const restore = installGlobals(env);
  const realSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket;
  let error = null;
  try {
    // A fresh module instance per boot (?v=N): a view keeps its state at module level, and each
    // test needs its own page, socket and history.
    await import(`../web/views/${name}/${name}.js?v=${++instances}`);
  } catch (err) {
    error = err;
  }
  const socket = FakeSocket.all[0] || null;
  return {
    name, env, socket,
    get error() { return error; },
    restore() {
      FakeSocket.listening = false;
      restore();
      if (realSocket === undefined) delete globalThis.WebSocket;
      else globalThis.WebSocket = realSocket;
    },
  };
}

/** Frames, 40 ms apart: a paused view draws at 30 fps, so this keeps its gate open. */
function step(view, frames = 3, gap = 40) {
  for (let i = 0; i < frames; i++) {
    clock += gap;
    view.env.flush(clock);
  }
}

function send(view, message) {
  assert.ok(view.socket, `${view.name} opened a socket`);
  view.socket.recv({ v: 1, ...message });
}

function connect(view) { view.socket.open(); }

// ---- what a screen shows ------------------------------------------------------------------

function byClass(view, name) { return selectAll(view.env.body, `.${name}`); }

/** The text of everything inside the first element that `selector` finds. */
function textIn(view, selector) {
  const root = selectAll(view.env.body, selector)[0];
  if (!root) return "";
  const parts = [];
  walk(root, (node) => {
    if (node.nodeType === 3) {
      if (String(node.textContent || "").trim()) parts.push(String(node.textContent).trim());
    } else if (node.nodeType === 1 && !node.children.length && String(node.textContent || "").trim()) {
      parts.push(String(node.textContent).trim());
    }
  });
  return parts.join(" ");
}

/** The shared status line a look mounts (shared/lyricstatus.js mountStatus), if it has one. */
function mountedStatus(view) {
  const el = byClass(view, "ag-status")[0];
  return el ? { text: el.textContent, shown: el.classSet.has("on") } : null;
}

/** A box a look keeps its own note in, by id: its text, and whether it is on screen. */
function box(view, id) {
  const el = selectAll(view.env.body, `#${id}`)[0];
  if (!el) return null;
  return { text: String(el.textContent || ""), shown: !el.hidden };
}

// The lyrics a made-up song has in each state.
const TRACK = {
  id: "trk000000001", title: "Paper Lanterns", artist: "The Tidepools", album: "Harbour Lights",
  duration_ms: 48000, art_url: "", palette: ["#ff8a3d", "#3dc3ff", "#9d6bff"], accent: "#ff8a3d",
};
const SYNced = {
  track_id: TRACK.id, status: "synced", word_synced: false, source: "mock",
  lines: [
    { start_ms: 1000, end_ms: 6000, text: "Paper lanterns drift" },
    { start_ms: 6000, end_ms: 12000, text: "" },                    // an instrumental gap
    { start_ms: 12000, end_ms: 16000, text: "Copper evening falls" },
    { start_ms: 16000, end_ms: 24000, text: "Quiet boats go home" },
  ],
  plain: null,
};
// The same song with its words upgraded to real word timing, and a new first line.
const SYNCED_WORDS = {
  track_id: TRACK.id, status: "synced", word_synced: true, source: "mock",
  lines: [{
    start_ms: 1000, end_ms: 6000, text: "Copper evening falls",
    words: [
      { text: "Copper", start_ms: 1000, end_ms: 2200 },
      { text: "evening", start_ms: 2200, end_ms: 4000 },
      { text: "falls", start_ms: 4000, end_ms: 6000 },
    ],
  }],
  plain: null,
};
const PLAIN = {
  track_id: TRACK.id, status: "plain", source: "mock",
  plain: "Paper lanterns drift\nCopper evening falls\nQuiet boats go home",
  lines: [],
};

function playback(trackId, positionMs, playing = false) {
  return {
    type: "playback", track_id: trackId, playing, position_ms: positionMs,
    sampled_at_ms: Date.now(), rate: 1, reason: "tick",
  };
}

// --- Kinetic: something on screen in every state (AG33) ------------------------------------

test("kinetic: no lyrics, loading, an instrumental or no song never goes blank", async () => {
  const view = await boot("kinetic");
  try {
    assert.equal(view.error, null, `kinetic booted: ${view.error && view.error.message}`);

    // Nothing is playing, and the app is not reachable yet.
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Waiting for Afterglow…", shown: true });

    // Connected, still nothing playing. The song card is on for the rest of the test.
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0, kinetic_card: "always" });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Nothing playing", shown: true });

    // A song whose lyrics are still on their way: the card names it, the line says what is happening.
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 0));
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Loading lyrics…", shown: true });
    assert.match(textIn(view, ".kc"), /Paper Lanterns/, "the song card names the song");

    // An instrumental is not "missing lyrics", and it is not blank either.
    send(view, { type: "lyrics", track_id: TRACK.id, status: "instrumental", source: "mock", lines: [], plain: null });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Instrumental", shown: true });

    // No lyric for this song at all.
    send(view, { type: "lyrics", track_id: TRACK.id, status: "not_found", lines: [], plain: null });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Lyrics unavailable", shown: true });

    // Lyrics with nothing to draw (every line blank) are a missing lyric, not a blank screen.
    send(view, {
      type: "lyrics", track_id: TRACK.id, status: "synced", source: "mock",
      lines: [{ start_ms: 1000, end_ms: 6000, text: "   " }], plain: null,
    });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Lyrics unavailable", shown: true });

    // And with the song card off, the same states say the same thing.
    send(view, { type: "settings", lyrics_offset_ms: 0, kinetic_card: "off" });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Lyrics unavailable", shown: true });
    send(view, { type: "track", track: null });
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Nothing playing", shown: true });
  } finally {
    view.restore();
  }
});

test("kinetic: a gap shows the dots, and so does the wait before the first line", async () => {
  const view = await boot("kinetic");
  try {
    assert.equal(view.error, null, `kinetic booted: ${view.error && view.error.message}`);
    connect(view);
    // The card is off: before the first line there is no word and no card on screen.
    send(view, { type: "settings", lyrics_offset_ms: 0, kinetic_card: "off" });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    send(view, playback(TRACK.id, 200));
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "…", shown: true }, "before the first line: the dots");

    // Mid-line: the word is the picture, and the line says nothing.
    send(view, playback(TRACK.id, 2500));
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "", shown: false }, "a word is on screen");
    assert.match(textIn(view, "#words"), /Paper|lanterns/, "the line's words are drawn");

    // The instrumental line between the two sung ones.
    send(view, playback(TRACK.id, 8000));
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "…", shown: true }, "an instrumental gap: the dots");
  } finally {
    view.restore();
  }
});

test("kinetic: a plain lyric upgraded to a synced one draws the new words (AG34)", async () => {
  const view = await boot("kinetic");
  try {
    assert.equal(view.error, null, `kinetic booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 2500));
    send(view, { type: "lyrics", ...PLAIN });
    step(view, 3);
    assert.match(textIn(view, "#words"), /Paper|lanterns/, "the plain line is drawn as words");
    assert.deepEqual(mountedStatus(view), { text: "", shown: false }, "and it says nothing over it");

    // The same song, upgraded: the words are new, and real word timing arrived with them.
    send(view, { type: "lyrics", ...SYNCED_WORDS });
    step(view, 3);
    const text = textIn(view, "#words");
    assert.match(text, /Copper|evening|falls/, "the synced words are drawn");
    assert.ok(!/Paper|lanterns/.test(text), `the words estimated for the plain lyric are gone: ${text}`);
  } finally {
    view.restore();
  }
});

// --- Bubbles: a plain lyric is a chat, not a throw (AG34) ----------------------------------

test("bubbles: a plain lyric is drawn as bubbles", async () => {
  const view = await boot("bubbles");
  try {
    assert.equal(view.error, null, `bubbles booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 2500));
    send(view, { type: "lyrics", ...PLAIN });
    step(view, 4);
    assert.ok(byClass(view, "item").length > 0, "the line arrives as a bubble");
    assert.match(textIn(view, "#stack"), /Paper|lanterns|drift/, "with its words in it");
    const caption = selectAll(view.env.body, "#caption")[0];
    assert.equal(caption.textContent, "", "and no note over a song with lyrics");
    assert.ok(!caption.classSet.has("on"), "the note is not shown");
  } finally {
    view.restore();
  }
});

// --- Cascade: nothing playing says so (AG33), and the connection is followed (AG32) ---------

test("cascade: with no song the line says so, and a connection change says it again", async () => {
  const view = await boot("cascade");
  try {
    assert.equal(view.error, null, `cascade booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Waiting for Afterglow…", shown: true });

    connect(view);
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Nothing playing", shown: true });

    // A song without lyrics: the title card names it, and the line says why there are no words.
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 0));
    step(view, 2);
    assert.deepEqual(mountedStatus(view), { text: "Loading lyrics…", shown: true });
    assert.match(textIn(view, "#stage"), /Paper Lanterns/, "the title card names the song");
  } finally {
    view.restore();
  }
});

// --- Liquid: a gap between lines is the dots, not an empty page (AG33) ----------------------

test("liquid: seeking into a gap shows the dots, and the connection is followed", async () => {
  const view = await boot("liquid");
  try {
    assert.equal(view.error, null, `liquid booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.equal(box(view, "current-text").text, "Waiting for Afterglow…");

    connect(view);
    step(view, 3);
    assert.equal(box(view, "current-text").text, "Nothing playing", "the connection is followed (AG32)");

    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    send(view, playback(TRACK.id, 2500));
    step(view, 3);
    const sung = box(view, "status");
    assert.equal(sung.shown, false, "with a line on screen the note is away");

    // The instrumental line: the canvas keeps only the goo, so the note says the song is still here.
    send(view, playback(TRACK.id, 8000, true), { reason: "seek" });
    step(view, 3);
    const gap = box(view, "status");
    assert.equal(gap.shown, true, "the note is on screen in the gap");
    assert.match(textIn(view, "#status"), /…/, `the dots, not an empty page: ${JSON.stringify(gap)}`);
  } finally {
    view.restore();
  }
});

// --- Map: the connection is followed, and the page is not left empty (AG32, AG33) -----------

test("map: a connection change says so, and the map fading out leaves the dots", async () => {
  const view = await boot("map");
  try {
    assert.equal(view.error, null, `map booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.equal(box(view, "status").text, "Waiting for Afterglow…");

    connect(view);
    step(view, 3);
    assert.equal(box(view, "status").text, "Nothing playing", `the connection is followed: ${JSON.stringify(box(view, "status"))}`);

    // A song whose last word is long gone: the map fades out, and the dots take its place.
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    send(view, playback(TRACK.id, 30000));
    step(view, 4);
    const note = box(view, "status");
    assert.equal(note.shown, true, "something is on screen once the walk has faded");
    assert.match(note.text, /…/, `the dots: ${JSON.stringify(note)}`);
  } finally {
    view.restore();
  }
});

test("map: a paused song paints its city once, and a seek paints again", async () => {
  const view = await boot("map");
  try {
    assert.equal(view.error, null, `map booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    send(view, playback(TRACK.id, 2500));
    step(view, 4);

    const canvas = selectAll(view.env.body, "#stage")[0];
    const paints = () => canvas.ops.filter((op) => op[0] === "clearRect").length;
    const first = paints();
    assert.ok(first > 0, "the walk is on the canvas");

    // Paused: nothing on screen changes, so the city is not painted again (AG35).
    step(view, 12);
    assert.equal(paints(), first, "no repaint while the song stands still");

    // A seek moves the puck, so it paints at once.
    send(view, { ...playback(TRACK.id, 14000), reason: "seek" });
    step(view, 3);
    assert.ok(paints() > first, "a seek paints the map again");
  } finally {
    view.restore();
  }
});

// --- Glass, Lens, Album and Eclipse: the connection is followed too (AG32) ------------------

test("glass: a connection change replaces Waiting for Afterglow…", async () => {
  const view = await boot("glass");
  try {
    assert.equal(view.error, null, `glass booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.equal(box(view, "current-text").text, "Waiting for Afterglow…");
    connect(view);
    step(view, 3);
    assert.equal(box(view, "current-text").text, "Nothing playing");
    assert.match(textIn(view, "#status"), /Nothing playing/, "and the card in the middle says it");
  } finally {
    view.restore();
  }
});

test("lens: a connection change replaces Waiting for Afterglow…", async () => {
  const view = await boot("lens");
  try {
    assert.equal(view.error, null, `lens booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.equal(box(view, "current-text").text, "Waiting for Afterglow…");
    connect(view);
    step(view, 3);
    assert.equal(box(view, "current-text").text, "Nothing playing");
  } finally {
    view.restore();
  }
});

test("album: a connection change replaces Waiting for Afterglow…", async () => {
  const view = await boot("album");
  try {
    assert.equal(view.error, null, `album booted: ${view.error && view.error.message}`);
    step(view, 3);
    assert.equal(box(view, "idle").text, "Waiting for Afterglow…");
    connect(view);
    step(view, 3);
    assert.equal(box(view, "idle").text, "Nothing playing");
  } finally {
    view.restore();
  }
});

test("album: the visualizer button swaps with lyrics and follows the screen layout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = await boot("album", { search: "?monitor=album-test" });
  try {
    assert.ifError(view.error);
    connect(view);
    const extras = byClass(view, "ag-cb-extra");
    const lyrics = extras.find((button) => button.dataset.cbId === "lyrics");
    const visualizer = extras.find((button) => button.dataset.cbId === "visualizer");
    assert.ok(visualizer, "the player bar has a Visualizer button");
    assert.equal(extras.indexOf(visualizer), extras.indexOf(lyrics) + 1);
    assert.ok(visualizer.hidden && lyrics.hidden, "the buttons wait for a song");

    send(view, { type: "track", track: TRACK });
    assert.ok(!visualizer.hidden && !lyrics.hidden);
    assert.equal(box(view, "visualizer").shown, false, "opt-in in Big cover");
    lyrics.click();
    assert.equal(box(view, "lyr").shown, true);

    visualizer.click();
    assert.equal(visualizer.getAttribute("aria-pressed"), "true");
    assert.equal(lyrics.getAttribute("aria-pressed"), "false");
    assert.equal(box(view, "visualizer").shown, true);
    assert.equal(box(view, "lyr").shown, false);

    send(view, { type: "settings", album_layout: "card" });
    assert.equal(box(view, "visualizer").shown, true, "selection survives a layout change");
    visualizer.click();
    assert.equal(box(view, "lyr").shown, true, "the card returns to lyrics");
    visualizer.click();
    lyrics.click();
    assert.equal(box(view, "lyr").shown, true, "the Lyrics button also returns to lyrics");

    send(view, { type: "track", track: null });
    assert.ok(visualizer.hidden && lyrics.hidden);
  } finally {
    view.restore();
  }
});

test("album: the visualizer follows live frequency bands and settles when audio stops", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => clock);
  const view = await boot("album", { search: "?visualizer=1" });
  try {
    assert.ifError(view.error);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 2000, true));
    const chart = selectAll(view.env.body, "#visualizer")[0];
    assert.ok(chart && !chart.hidden, "open directly in visualizer mode");
    const bars = byClass(view, "album-band");
    const height = (bar) => parseFloat(bar.style.getPropertyValue("--band-height"));
    assert.ok(bars.length > 1);

    send(view, { type: "audio", level: 0.6, spectrum: Array.from({ length: 24 }, (_, i) => i < 6 ? 1 : 0) });
    step(view, 5);
    assert.ok(height(bars[0]) > height(bars.at(-1)) + 30, "bass raises the low end");
    send(view, { type: "audio", level: 0.6, spectrum: Array.from({ length: 24 }, (_, i) => i < 18 ? 0 : 1) });
    step(view, 10);
    assert.ok(height(bars.at(-1)) > height(bars[0]) + 30, "treble raises the high end");
    step(view, 30);
    assert.ok(Math.max(...bars.map(height)) < 10, "stale audio settles to the baseline");

    send(view, { type: "audio", level: 0.6 });
    step(view, 5);
    assert.ok(Math.max(...bars.map(height)) > 20, "level-only feeds still move the visualizer");
    send(view, playback(TRACK.id, 2000));
    step(view, 15);
    assert.ok(Math.max(...bars.map(height)) < 10, "pausing settles to the baseline");

    send(view, { type: "settings", reduced_motion: true });
    step(view);
    const still = bars.map(height);
    send(view, playback(TRACK.id, 2000, true));
    send(view, { type: "audio", level: 1, spectrum: Array(24).fill(1) });
    step(view, 5);
    assert.deepEqual(bars.map(height), still, "reduced motion keeps the bars still");
  } finally {
    view.restore();
  }
});

test("eclipse: the connection is followed, and a short plain lyric never runs out", async () => {
  const view = await boot("eclipse");
  try {
    assert.equal(view.error, null, `eclipse booted: ${view.error && view.error.message}`);
    step(view, 2);
    assert.equal(box(view, "lyric-status").text, "Waiting for Afterglow…");

    connect(view);
    step(view, 3);
    assert.equal(box(view, "lyric-status").text, "Nothing playing", "the connection is followed (AG32)");

    // Three plain lines over a 48 s song, at 40 s: the last line is still the song's.
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    send(view, playback(TRACK.id, 40000));
    step(view, 3);
    assert.match(textIn(view, "#lyric-lines"), /Quiet|boats|home/, "the last plain line is on screen");
    assert.equal(box(view, "lyric-status").shown, false, "and no note is over it");
  } finally {
    view.restore();
  }
});

test("vinyl: without WebGL the wall still says what is going on, and plain lyrics are read", async () => {
  const view = await boot("vinyl");
  const wall = () => textIn(view, "#wall .line.on");
  try {
    assert.equal(view.error, null, `vinyl booted: ${view.error && view.error.stack}`);
    step(view, 2);
    assert.equal(wall(), "Waiting for Afterglow…");
    connect(view);
    step(view, 3);
    assert.equal(wall(), "Nothing playing");
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    send(view, playback(TRACK.id, 40000));
    step(view, 3);
    assert.match(wall(), /Quiet|boats|home/, "the last plain line is on the wall");
    send(view, { type: "lyrics", ...SYNced });
    send(view, playback(TRACK.id, 8000, true));
    step(view, 3);
    assert.equal(wall(), "…", "a gap is the dots");
  } finally {
    view.restore();
  }
});

// --- Notifications: the line it says is a live region, written once per change (AG06) --------

test("notifications: its one line is a live region, written once per change and not per frame", async () => {
  const view = await boot("notifications");
  try {
    assert.equal(view.error, null, `notifications booted: ${view.error && view.error.message}`);
    const el = selectAll(view.env.body, "#current-text")[0];
    assert.ok(el, "the line is on the page");
    assert.equal(el.getAttribute("role"), "status", "it is announced as it changes");
    assert.equal(el.getAttribute("aria-live"), "polite");

    // Count the writes: a live region re-announces on every change, so a paused page must not
    // rewrite it frame after frame.
    let text = el.textContent;
    let writes = 0;
    Object.defineProperty(el, "textContent", {
      configurable: true,
      get: () => text,
      set: (value) => { writes += 1; text = String(value); },
    });

    connect(view);
    step(view, 3);
    assert.equal(text, "Nothing playing", "nothing playing is what it says");
    const settled = writes;
    assert.equal(settled, 1, `written once, not once a frame: ${settled}`);
    step(view, 8);
    assert.equal(writes, settled, "and not again while nothing changes");
  } finally {
    view.restore();
  }
});

// --- Neon and Ribbon: a plain lyric upgraded to a synced one (AG34) -------------------------

test("neon: a plain lyric upgraded to a synced one draws the new words", async () => {
  const view = await boot("neon");
  try {
    assert.equal(view.error, null, `neon booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 2500));
    send(view, { type: "lyrics", ...PLAIN });
    step(view, 3);
    assert.match(textIn(view, "#stage"), /Paper|lanterns/, "the plain line lights up");

    send(view, { type: "lyrics", ...SYNCED_WORDS });
    step(view, 3);
    const text = textIn(view, "#stage");
    assert.match(text, /Copper|evening|falls/, "the synced words light up");
    assert.ok(!/Paper|lanterns/.test(text), `the signs for the plain lyric are gone: ${text}`);
  } finally {
    view.restore();
  }
});

test("ribbon: a plain lyric upgraded to a synced one draws the new words", async () => {
  const view = await boot("ribbon");
  try {
    assert.equal(view.error, null, `ribbon booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, playback(TRACK.id, 2500));
    send(view, { type: "lyrics", ...PLAIN });
    step(view, 3);
    const letters = () => textIn(view, "#lines").replace(/\s+/g, "");
    assert.match(letters(), /Paperlanterns/, "the plain line is laid out");

    send(view, { type: "lyrics", ...SYNCED_WORDS });
    step(view, 3);
    const text = letters();
    assert.match(text, /Coppereveningfalls/, "the synced words are laid out");
    assert.ok(!/Paperlanterns/.test(text), `the layout for the plain lyric is gone: ${text}`);
  } finally {
    view.restore();
  }
});

// ==== round 3 ==============================================================================
// A re-review of the lyric states found four places still wrong, each with the frame or the number
// behind it: a look that still moves with Reduce Motion, plain lyrics that run out before their song
// does, synced playback that goes blank between lines, and words on screen that nobody announces.
// Every test below boots the view itself and runs its frames, as the ones above do.

// ---- a canvas drawing, as values a comparison can hold -------------------------------------

function normValue(value) {
  if (typeof value === "number") return Number(value.toFixed(6));
  if (value instanceof FakePath) return ["Path2D", drawingOps(value.ops)];
  if (Array.isArray(value)) return value.map(normValue);
  if (value && typeof value === "object") return "shape";
  return value;
}

/** The calls a canvas recorded, with numbers rounded and Path2D geometry preserved. */
function drawingOps(ops) {
  return ops.map((op) => op.map(normValue));
}

/** What the canvas a look draws its band into added since `from`, as a comparable drawing. */
function frameOps(view, selector, from) {
  const canvas = selectAll(view.env.body, selector)[0];
  assert.ok(canvas, `${selector} is on the page`);
  return drawingOps(canvas.ops.slice(from));
}

/** How much the canvas a look draws its band into has recorded so far. */
function opsCount(view, selector) {
  const canvas = selectAll(view.env.body, selector)[0];
  return canvas ? canvas.ops.length : 0;
}

/** The line Eclipse is drawing right now (its words, in order), or "" when it draws none. */
function eclipseLine(view) {
  return textIn(view, ".lyric-current");
}

/** The opacity Neon gave each of its signs (a sign's outline alone is a line on the wall). */
function signOpacity(view) {
  return selectAll(view.env.body, ".sign").map((el) => Number(el.style.opacity || 0));
}

// The song's words for the reduced-motion frame: a short first line (a banner), then a line that asks
// a question - the assistant panel with the rainbow rim (plan.js kindFor). The panel starts two
// seconds in, on its own, with no listening capsule before it.
const QUESTION = {
  track_id: TRACK.id, status: "synced", word_synced: true, source: "mock",
  lines: [
    {
      start_ms: 500, end_ms: 1200, text: "Oh",
      words: [{ text: "Oh", start_ms: 500, end_ms: 1200 }],
    },
    {
      start_ms: 2000, end_ms: 6000, text: "Where did you go?",
      words: [
        { text: "Where", start_ms: 2000, end_ms: 3000 },
        { text: "did", start_ms: 3000, end_ms: 3800 },
        { text: "you", start_ms: 3800, end_ms: 4800 },
        { text: "go?", start_ms: 4800, end_ms: 6000 },
      ],
    },
  ],
  plain: null,
};

// --- 1. Reduce Motion: the band is one still picture ---------------------------------------

test("notifications: with Reduce Motion the band paints the same picture a moment later", async () => {
  // Three frames, 200 ms apart, all inside the panel's first word: without Reduce Motion the arrival
  // echo is growing out of the card and the rim is turning with the song, so they differ.
  const frames = async (search) => {
    const view = await boot("notifications", { search });
    try {
      assert.equal(view.error, null, `notifications booted: ${view.error && view.error.message}`);
      connect(view);
      send(view, { type: "settings", lyrics_offset_ms: 0 });
      send(view, { type: "track", track: TRACK });
      send(view, { type: "lyrics", ...QUESTION });
      // One frame at a position, as the canvas drew it: the mark is taken before the frame runs, so
      // each drawing is exactly what that position painted.
      const at = (positionMs) => {
        send(view, playback(TRACK.id, positionMs));
        const mark = opsCount(view, "#feed");
        step(view, 1);
        return frameOps(view, "#feed", mark);
      };
      at(2050);                         // the panel arrives, and that frame is the one to beat
      const first = at(2100);
      assert.ok(first.length > 0, "the panel was painted");
      return { first, second: at(2300), third: at(2500) };
    } finally {
      view.restore();
    }
  };

  const still = await frames("?motion=reduced");
  assert.deepEqual(still.second, still.first, "Reduce Motion: the second frame is the first one");
  assert.deepEqual(still.third, still.first, "and the third is too");

  const moving = await frames("");
  assert.notDeepEqual(moving.second, moving.first, "without Reduce Motion the same frames move");
});

// --- 2. Plain lyrics: the last line is held, a slot is never too short ---------------------

test("map: three plain lines over 48 s still have their last one at 47 s", async () => {
  const view = await boot("map");
  try {
    assert.equal(view.error, null, `map booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    // The last line's share of the song is 32 s - 48 s: near its end the walk is still walking.
    send(view, playback(TRACK.id, 47000));
    step(view, 4);
    const note = box(view, "status");
    assert.equal(note.shown, false, `the walk, not the dots: ${JSON.stringify(note)}`);
    assert.match(box(view, "current-text").text, /Quiet boats go home/, "the last line's words are on the map");
  } finally {
    view.restore();
  }
});

test("notifications: three plain lines over 48 s still have their last one at 47 s", async () => {
  const view = await boot("notifications");
  try {
    assert.equal(view.error, null, `notifications booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    send(view, playback(TRACK.id, 47000));
    step(view, 4);
    const el = selectAll(view.env.body, "#current-text")[0];
    assert.ok(!el.classSet.has("shown"), `the feed, not the dots: ${el.textContent}`);
    assert.equal(el.textContent, "Quiet boats go home", "the last line is the one on screen");
  } finally {
    view.restore();
  }
});

test("eclipse: with no duration to spread over, a plain lyric still has its last line", async () => {
  const view = await boot("eclipse");
  try {
    assert.equal(view.error, null, `eclipse booted: ${view.error && view.error.message}`);
    connect(view);
    // A song whose duration never arrives: three plain lines, six seconds each. A minute in, the
    // last one is what the screen shows, not an empty page.
    send(view, { type: "track", track: { ...TRACK, duration_ms: undefined } });
    send(view, { type: "lyrics", ...PLAIN });
    send(view, playback(TRACK.id, 60000));
    step(view, 3);
    assert.equal(eclipseLine(view), "Quiet boats go home", "the last plain line is held");
    assert.equal(box(view, "lyric-status").shown, false, "and no note is over it");
  } finally {
    view.restore();
  }
});

test("eclipse: 400 plain lines in a 12 s song spread evenly so every line is reachable", async () => {
  const texts = Array.from({ length: 400 }, (_, index) => `Made up line ${index + 1}`);
  const view = await boot("eclipse");
  try {
    assert.equal(view.error, null, `eclipse booted: ${view.error && view.error.message}`);
    connect(view);
    // 12 s over 400 lines is 30 ms a line: dense plain lyrics spread evenly over the duration
    // rather than clamping to 2.5 s per line, so the 400th line is reachable before the track ends.
    send(view, { type: "track", track: { ...TRACK, duration_ms: 12000 } });
    send(view, { type: "lyrics", ...PLAIN, plain: texts.join("\n") });
    send(view, playback(TRACK.id, 11980));
    step(view, 3);
    assert.equal(eclipseLine(view), "Made up line 400", "the four hundredth line is reachable at track end");
  } finally {
    view.restore();
  }
});

// --- 3. Synced playback: a look is never empty while a line is drawn or due -----------------

test("neon: with the song card off, the wait before the first line shows the dots", async () => {
  const view = await boot("neon");
  try {
    assert.equal(view.error, null, `neon booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0, neon_card: "off" });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    // 200 ms in, the first line is 800 ms away: no sign is on the wall and the card is off.
    send(view, playback(TRACK.id, 200));
    step(view, 3);
    assert.deepEqual(signOpacity(view), [], "no sign is on the wall yet");
    assert.deepEqual(mountedStatus(view), { text: "…", shown: true }, "so the dots stand there");
  } finally {
    view.restore();
  }
});

test("neon: the dots are not drawn over the sign that is already coming in", async () => {
  const view = await boot("neon");
  try {
    assert.equal(view.error, null, `neon booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0, neon_card: "off" });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    // 100 ms before the third line starts, inside its 120 ms lead: its outline is on the wall and
    // its words are not lit yet, which is what used to leave the dots on top of it.
    send(view, playback(TRACK.id, 11900));
    step(view, 3);
    const opacities = signOpacity(view);
    assert.ok(opacities.some((o) => o > 0), `the next sign's outline is on the wall: ${opacities}`);
    assert.deepEqual(mountedStatus(view), { text: "", shown: false }, "and the dots are not over it");
  } finally {
    view.restore();
  }
});

test("bubbles: a song that opens a second in still shows the typing dots", async () => {
  const view = await boot("bubbles");
  try {
    assert.equal(view.error, null, `bubbles booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    // 200 ms in, the first line is 1 s away: too near for the old three-second rule, and a thread
    // with nothing in it is a blank screen.
    send(view, playback(TRACK.id, 200));
    step(view, 4);
    assert.ok(byClass(view, "dots").length > 0, "the other side is typing");
    const caption = selectAll(view.env.body, "#caption")[0];
    assert.equal(caption.textContent, "", "and no note is over the thread");
  } finally {
    view.restore();
  }
});

test("kinetic: paused exactly where a word starts, the dots stand in for it", async () => {
  const view = await boot("kinetic");
  try {
    assert.equal(view.error, null, `kinetic booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0, kinetic_card: "off" });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    // The clock stops on the very timestamp the first word starts at: its row exists, with an
    // opacity of 0, so nothing is drawn yet. (The view reads the song's position plus the built-in
    // lyric lead, so the song stands 80 ms behind the word to put the view exactly on it.)
    send(view, playback(TRACK.id, 1000 - LYRICS_LEAD_MS));
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "…", shown: true }, "the dots, while no word is drawn");

    // 100 ms later the word is drawn, and the dots go.
    send(view, playback(TRACK.id, 1100 - LYRICS_LEAD_MS));
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "", shown: false }, "a word is on screen");
    assert.match(textIn(view, "#words"), /Paper|lanterns/, "and it is the line's first word");
  } finally {
    view.restore();
  }
});

// --- 4. Visible = announced ---------------------------------------------------------------

test("notifications: the line is announced as it starts, and the note on screen is announced", async () => {
  const view = await boot("notifications");
  try {
    assert.equal(view.error, null, `notifications booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });
    // Before the first line: the dots, on the page and in the live region, as the same words.
    send(view, playback(TRACK.id, 200));
    step(view, 3);
    const el = selectAll(view.env.body, "#current-text")[0];
    assert.equal(el.textContent, "…", "the dots are announced");
    assert.ok(el.classSet.has("shown"), "and they are the words on screen");

    // The line starts: its whole text is announced, once, and it is the canvas that draws it, one
    // word at a time (the live region carries the line, the way Map's does).
    let writes = 0;
    let text = el.textContent;
    Object.defineProperty(el, "textContent", {
      configurable: true,
      get: () => text,
      set: (value) => { writes += 1; text = String(value); },
    });
    send(view, playback(TRACK.id, 1200));
    step(view, 3);
    assert.equal(text, "Paper lanterns drift", "the line is what is announced");
    assert.ok(!el.classSet.has("shown"), "and it is the canvas that shows it");
    assert.equal(writes, 1, `announced once, not once a frame: ${writes}`);
    step(view, 4);
    assert.equal(writes, 1, "and not again while the line stands");

    // A card that is not a line - the glance row of a long silence - draws the song it names, so the
    // song, its artist, and the gap countdown are announced once when the glance appears.
    send(view, playback(TRACK.id, 8000));
    step(view, 3);
    assert.equal(text, "Now playing — Paper Lanterns. The Tidepools. Next lyric in 4 seconds",
      "the glance row's words and gap context are announced");
    assert.ok(!el.classSet.has("shown"), "the canvas draws them, so the line itself stays off the page");
    const glanceWrites = writes;
    send(view, playback(TRACK.id, 9000));
    step(view, 3);
    send(view, playback(TRACK.id, 10000));
    step(view, 3);
    assert.equal(writes, glanceWrites, "the glance countdown does not re-announce every second");

    // A note on screen is a note announced: the same element, the same words. With the lyric gone
    // (an instrumental, in the app's shared wording) the canvas has nothing to draw, and what it
    // says is what it announces.
    send(view, { type: "lyrics", track_id: TRACK.id, status: "instrumental", source: "mock", lines: [], plain: null });
    step(view, 3);
    assert.equal(text, "Paper Lanterns. The Tidepools. Instrumental", "the note is announced");
    assert.ok(el.classSet.has("shown"), "and it is the words on screen");
  } finally {
    view.restore();
  }
});

test("constellation: the words it paints are on the page for a screen reader", async () => {
  const view = await boot("constellation");
  try {
    assert.equal(view.error, null, `constellation booted: ${view.error && view.error.message}`);
    assert.ok(mountedStatus(view), "the shared status line is mounted");
    step(view, 3);
    assert.deepEqual(mountedStatus(view), { text: "Waiting for Afterglow…", shown: true }, "the words the canvas paints, in the DOM");

    connect(view);
    step(view, 3);
    assert.equal(mountedStatus(view).text, "Nothing playing", "and they follow the connection");

    // A song with no lyrics: the canvas says why, and so does the page.
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", track_id: TRACK.id, status: "instrumental", source: "mock", lines: [], plain: null });
    step(view, 3);
    assert.equal(mountedStatus(view).text, "Paper Lanterns. Instrumental", "the canvas message, in the DOM");
  } finally {
    view.restore();
  }
});

// ==== round 4 (P2 fixes) ====================================================================

// --- 1. Notifications Reduce Motion: widget blobs, glance ring, capsule bars, harness ---

test("harness: save() and restore() restore all canvas state including miterLimit", () => {
  const ops = [];
  const ctx = makeContext(ops);
  ctx.miterLimit = 4;
  ctx.save();
  ctx.miterLimit = 2;
  ctx.globalAlpha = 0.25;
  ctx.restore();
  assert.equal(ctx.miterLimit, 4, "miterLimit is restored");
  assert.equal(ctx.globalAlpha, 1, "globalAlpha is restored");
});

test("notifications: with Reduce Motion widget, glance and listening capsule are static within a second", async () => {
  // Song with: widget first line (2+ words), long silence -> glance + listening capsule -> assistant panel.
  const RICH = {
    track_id: TRACK.id, status: "synced", word_synced: true, source: "mock",
    lines: [
      {
        start_ms: 1000, end_ms: 4000, text: "Paper lanterns",
        words: [
          { text: "Paper", start_ms: 1000, end_ms: 2500 },
          { text: "lanterns", start_ms: 2500, end_ms: 4000 },
        ],
      },
      {
        start_ms: 16000, end_ms: 20000, text: "Where did you go?",
        words: [
          { text: "Where", start_ms: 16000, end_ms: 17000 },
          { text: "did", start_ms: 17000, end_ms: 18000 },
          { text: "you", start_ms: 18000, end_ms: 19000 },
          { text: "go?", start_ms: 19000, end_ms: 20000 },
        ],
      },
    ],
    plain: null,
  };

  const capture = async (search, positions) => {
    const view = await boot("notifications", { search });
    try {
      assert.equal(view.error, null, `notifications booted: ${view.error && view.error.message}`);
      connect(view);
      send(view, { type: "settings", lyrics_offset_ms: 0 });
      send(view, { type: "track", track: TRACK });
      send(view, { type: "lyrics", ...RICH });
      return positions.map((pos) => {
        send(view, playback(TRACK.id, pos));
        const mark = opsCount(view, "#feed");
        step(view, 1);
        return frameOps(view, "#feed", mark);
      });
    } finally {
      view.restore();
    }
  };

  // Widget during a sung word (same second 0:01, inside "Paper" [1000..2500]).
  const stillWidget = await capture("?motion=reduced", [1100, 1400]);
  assert.ok(stillWidget[0].length > 0, "widget painted");
  assert.deepEqual(stillWidget[1], stillWidget[0], "widget is static with Reduce Motion");
  const movingWidget = await capture("", [1100, 1400]);
  assert.notDeepEqual(movingWidget[1], movingWidget[0], "widget moves without Reduce Motion");

  // Glance countdown ring during silence (200 ms apart within 0:06; jumps only on the next second).
  const stillGlance = await capture("?motion=reduced", [6050, 6250, 7050]);
  assert.ok(stillGlance[0].length > 0, "glance painted");
  assert.deepEqual(stillGlance[1], stillGlance[0], "glance ring does not sweep within a second");
  assert.notDeepEqual(stillGlance[2], stillGlance[0], "glance ring may jump per displayed second");
  const movingGlance = await capture("", [6050, 6250]);
  assert.notDeepEqual(movingGlance[1], movingGlance[0], "glance ring sweeps without Reduce Motion");

  // Listening capsule bars before assistant panel (panel starts at 16000, lead up to 2.4s -> pill visible at 14100..14400).
  const stillPill = await capture("?motion=reduced", [14100, 14300]);
  assert.ok(stillPill[0].length > 0, "capsule painted");
  assert.deepEqual(stillPill[1], stillPill[0], "listening capsule bars are static with Reduce Motion");
  const movingPill = await capture("", [14100, 14300]);
  assert.notDeepEqual(movingPill[1], movingPill[0], "listening capsule bars move without Reduce Motion");
});

// --- 2. Constellation: dots before first line and in gaps, announces timed lyrics ---

test("constellation: card off shows dots before first line and in gaps, and announces timed lyrics", async () => {
  const view = await boot("constellation");
  try {
    assert.equal(view.error, null, `constellation booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0, constellation_card: "off" });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });

    const canvasTextsSince = (mark) => selectAll(view.env.body, "#c")[0].ops
      .slice(mark)
      .filter((op) => op[0] === "fillText")
      .map((op) => String(op[1]));

    // Before the first line: dots on canvas and announced.
    send(view, playback(TRACK.id, 200));
    let mark = opsCount(view, "#c");
    step(view, 3);
    assert.ok(canvasTextsSince(mark).includes("…"), "dots painted before the first line");
    assert.deepEqual(mountedStatus(view), { text: "…", shown: true }, "dots announced before the first line");

    // Timed lyric starts: announced once in the status region.
    const statusEl = byClass(view, "ag-status")[0];
    let writes = 0;
    let statusText = statusEl.textContent;
    Object.defineProperty(statusEl, "textContent", {
      configurable: true,
      get: () => statusText,
      set: (value) => { writes += 1; statusText = String(value); },
    });
    send(view, playback(TRACK.id, 1200));
    step(view, 3);
    assert.equal(statusText, "Paper lanterns drift", "timed lyric is announced");
    assert.equal(writes, 1, "announced once when line starts");
    step(view, 4);
    assert.equal(writes, 1, "no per-frame chatter while line holds");

    // Inside an instrumental gap (after previous line fades): dots on canvas and announced.
    send(view, playback(TRACK.id, 8000));
    mark = opsCount(view, "#c");
    step(view, 3);
    assert.ok(canvasTextsSince(mark).includes("…"), "dots painted in instrumental gap");
    assert.equal(statusText, "…", "dots announced in instrumental gap");
  } finally {
    view.restore();
  }
});

// --- 3. Announcements: Bubbles, Album, Liquid, Floating ---

function trackWrites(el) {
  let text = el.textContent;
  let writes = 0;
  Object.defineProperty(el, "textContent", {
    configurable: true,
    get: () => text,
    set: (value) => { writes += 1; text = String(value); },
  });
  return { get text() { return text; }, get writes() { return writes; } };
}

test("bubbles: #caption is a polite live region and announces status changes once", async () => {
  const view = await boot("bubbles");
  try {
    assert.equal(view.error, null, `bubbles booted: ${view.error && view.error.message}`);
    const caption = selectAll(view.env.body, "#caption")[0];
    assert.ok(caption, "#caption exists");
    assert.equal(caption.getAttribute("role"), "status");
    assert.equal(caption.getAttribute("aria-live"), "polite");
    const log = trackWrites(caption);
    step(view, 3);
    assert.equal(log.text, "Waiting for Afterglow…");
    const first = log.writes;
    assert.equal(first, 1);
    step(view, 5);
    assert.equal(log.writes, first, "no per-frame writes");
    connect(view);
    step(view, 3);
    assert.equal(log.text, "Nothing playing");
    assert.equal(log.writes, first + 1, "updated once on reconnect");
  } finally {
    view.restore();
  }
});

test("album: #idle and #lyrNote are polite live regions and announce status changes once", async () => {
  const view = await boot("album");
  try {
    assert.equal(view.error, null, `album booted: ${view.error && view.error.message}`);
    const idle = selectAll(view.env.body, "#idle")[0];
    const note = selectAll(view.env.body, "#lyrNote")[0];
    assert.ok(idle && note, "#idle and #lyrNote exist");
    assert.equal(idle.getAttribute("role"), "status");
    assert.equal(idle.getAttribute("aria-live"), "polite");
    assert.equal(note.getAttribute("role"), "status");
    assert.equal(note.getAttribute("aria-live"), "polite");
    step(view, 2);
    assert.equal(idle.textContent, "Waiting for Afterglow…");
    const log = trackWrites(idle);
    connect(view);
    step(view, 3);
    assert.equal(log.text, "Nothing playing");
    assert.equal(log.writes, 1, "updated once on reconnect");
    step(view, 5);
    assert.equal(log.writes, 1, "no per-frame chatter");
  } finally {
    view.restore();
  }
});

test("liquid: live region announces visible status changes once without per-frame chatter", async () => {
  const view = await boot("liquid");
  try {
    assert.equal(view.error, null, `liquid booted: ${view.error && view.error.message}`);
    const live = selectAll(view.env.body, "#current-text")[0];
    assert.ok(live, "Liquid has a #current-text live region");
    assert.equal(live.getAttribute("role"), "status");
    assert.equal(live.getAttribute("aria-live"), "polite");
    const statusBox = selectAll(view.env.body, "#status")[0];
    assert.equal(statusBox.getAttribute("aria-hidden"), "true", "visual #status does not double-announce");
    step(view, 2);
    assert.equal(live.textContent, "Waiting for Afterglow…");
    const log = trackWrites(live);
    connect(view);
    step(view, 3);
    assert.equal(log.text, "Nothing playing");
    assert.equal(log.writes, 1, "updated once on reconnect");
    step(view, 5);
    assert.equal(log.writes, 1, "no per-frame chatter");
  } finally {
    view.restore();
  }
});

test("floating: status is announced via a live region not under aria-live='off'", async () => {
  const view = await boot("floating");
  try {
    assert.equal(view.error, null, `floating booted: ${view.error && view.error.message}`);
    const st = byClass(view, "ag-status")[0];
    assert.ok(st, "Floating mounts a live status element");
    assert.equal(st.getAttribute("role"), "status");
    assert.equal(st.getAttribute("aria-live"), "polite");
    // Ensure it does not sit under aria-live="off".
    for (let node = st.parentNode; node; node = node.parentNode) {
      assert.notEqual(node.getAttribute("aria-live"), "off", "status must not sit under aria-live=off");
    }
    step(view, 2);
    assert.equal(st.textContent, "Waiting for Afterglow…");
    const log = trackWrites(st);
    connect(view);
    step(view, 3);
    assert.equal(log.text, "Nothing playing");
    assert.equal(log.writes, 1, "announced once on reconnect");
    step(view, 5);
    assert.equal(log.writes, 1, "no per-frame chatter");
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", track_id: TRACK.id, status: "instrumental", source: "mock", lines: [], plain: null });
    step(view, 3);
    assert.equal(log.text, "Paper Lanterns. The Tidepools. Instrumental");
  } finally {
    view.restore();
  }
});

// --- 6. Eclipse end of plain lyrics: track end (48s/48s) and unknown duration past 30m ---

test("eclipse: keeps last plain line at exact track end (with lead) and past 30m with unknown duration", async () => {
  const view = await boot("eclipse");
  try {
    assert.equal(view.error, null, `eclipse booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 150 });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    send(view, playback(TRACK.id, 48000));
    step(view, 3);
    assert.equal(eclipseLine(view), "Quiet boats go home", "last plain line stays visible at 48s of 48s");
    assert.equal(box(view, "lyric-status").shown, false);

    // Unknown duration far past the old 30-minute hold.
    const unknown = { ...TRACK, id: "trk000000002", duration_ms: undefined };
    send(view, { type: "track", track: unknown });
    send(view, { type: "lyrics", ...PLAIN, track_id: unknown.id });
    send(view, playback(unknown.id, 60 * 60 * 1000));
    step(view, 3);
    assert.equal(eclipseLine(view), "Quiet boats go home", "last plain line stays visible past 30m when duration is unknown");
    assert.equal(box(view, "lyric-status").shown, false);

    // If somehow nothing is drawable (e.g., past the last synced line), show dots rather than blank.
    const syncedTrack = { ...TRACK, id: "trk000000003" };
    send(view, { type: "track", track: syncedTrack });
    send(view, { type: "lyrics", ...SYNced, track_id: syncedTrack.id });
    send(view, playback(syncedTrack.id, 30000));
    step(view, 3);
    assert.equal(selectAll(view.env.body, ".lyric-layer.on").length, 0, "no active lyric layer left");
    assert.deepEqual(box(view, "lyric-status"), { text: "…", shown: true }, "shows dots when nothing is drawable");
  } finally {
    view.restore();
  }
});

// ==== round 5 (P2 fixes) ====================================================================

// --- Floating: the dots where no line is, and every line read once -------------------------

/** The two places Floating writes a line: its main line, and the smaller one under it. */
function floatingText(view) {
  return { cur: textIn(view, "#cur"), next: textIn(view, "#next") };
}

test("floating: a gap and the outro after the last line show the dots, not the coming line", async () => {
  const view = await boot("floating");
  try {
    assert.equal(view.error, null, `floating booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0 });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });

    // A line: it is the main line, with the one after it underneath (the gap line is skipped).
    send(view, playback(TRACK.id, 2500));
    step(view, 3);
    assert.deepEqual(floatingText(view), { cur: "Paper lanterns drift", next: "Copper evening falls" },
      "a line, and the next one");

    // The instrumental line between the two sung ones: the dots, not the lyric that comes next.
    send(view, playback(TRACK.id, 8000));
    step(view, 3);
    const gap = floatingText(view);
    assert.equal(gap.cur, "…", `a gap shows the dots: ${JSON.stringify(gap)}`);
    assert.ok(!/Copper|evening|falls/.test(gap.cur), `and not the coming lyric: ${JSON.stringify(gap)}`);

    // Sung to its end: the dots take the window, because the song has nothing more to say.
    send(view, playback(TRACK.id, 25000));
    step(view, 3);
    const outro = floatingText(view);
    assert.equal(outro.cur, "…", `the outro keeps the dots: ${JSON.stringify(outro)}`);
    assert.equal(outro.next, "", "with no line under them");

    // And they stay, a moment and a dozen seconds later, until the track changes.
    for (const pos of [30000, 40000, 47000]) {
      send(view, playback(TRACK.id, pos));
      step(view, 3);
      assert.equal(floatingText(view).cur, "…", `still the dots at ${pos} ms of 48 s`);
    }
  } finally {
    view.restore();
  }
});

test("floating: each line is announced once as it changes, and so are the dots", async () => {
  const view = await boot("floating");
  try {
    assert.equal(view.error, null, `floating booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0 });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...SYNced });

    // Before the first line: the dots, in the shared polite region outside #text (aria-live="off").
    send(view, playback(TRACK.id, 200));
    step(view, 3);
    const el = byClass(view, "ag-status")[0];
    assert.ok(el, "Floating mounts the shared status line");
    assert.equal(el.getAttribute("aria-live"), "polite", "it is a polite live region");
    assert.equal(el.textContent, "…", "the wait before the first line is the dots");
    const log = trackWrites(el);

    // The first line starts: its whole text, once.
    send(view, playback(TRACK.id, 2500));
    step(view, 3);
    assert.equal(log.text, "Paper lanterns drift", "the line is what is announced");
    assert.equal(log.writes, 1, `announced once as it starts: ${log.writes}`);
    step(view, 5);
    assert.equal(log.writes, 1, "no per-word and no per-frame chatter");

    // The instrumental gap: the dots, once, as Constellation says them.
    send(view, playback(TRACK.id, 8000));
    step(view, 3);
    assert.equal(log.text, "…", "the gap is announced as the dots");
    assert.equal(log.writes, 2, `once, not once a frame: ${log.writes}`);
    step(view, 5);
    assert.equal(log.writes, 2, "and not again while the gap stands");

    // The next line, then the song's last: one announcement each, as each starts.
    send(view, playback(TRACK.id, 13000));
    step(view, 3);
    assert.equal(log.text, "Copper evening falls", "the second line");
    assert.equal(log.writes, 3, "announced once");
    send(view, playback(TRACK.id, 17000));
    step(view, 3);
    assert.equal(log.text, "Quiet boats go home", "the last line");
    assert.equal(log.writes, 4, "announced once");
    step(view, 5);
    assert.equal(log.writes, 4, "and not again while the line holds");

    // The outro: the dots once, and they hold until the track changes.
    send(view, playback(TRACK.id, 25000));
    step(view, 3);
    assert.equal(log.text, "…", "the outro is the dots");
    assert.equal(log.writes, 5, "announced once");
    step(view, 6);
    assert.equal(log.writes, 5, "no chatter after the last line");
  } finally {
    view.restore();
  }
});

test("floating: an untimed (plain) lyric's lines are announced once each, as they change", async () => {
  const view = await boot("floating");
  try {
    assert.equal(view.error, null, `floating booted: ${view.error && view.error.message}`);
    connect(view);
    send(view, { type: "settings", lyrics_offset_ms: 0 });
    send(view, { type: "track", track: TRACK });
    send(view, { type: "lyrics", ...PLAIN });
    // Three plain lines over 48 s: the first one is on screen a second in.
    send(view, playback(TRACK.id, 1000));
    step(view, 3);
    assert.equal(floatingText(view).cur, "Paper lanterns drift", "the first plain line is drawn as text");
    const log = trackWrites(byClass(view, "ag-status")[0]);
    assert.equal(log.text, "Paper lanterns drift", "and it is what a screen reader hears");

    send(view, playback(TRACK.id, 20000));
    step(view, 3);
    assert.equal(floatingText(view).cur, "Copper evening falls", "the second plain line");
    assert.equal(log.text, "Copper evening falls", "announced");
    assert.equal(log.writes, 1, `once: ${log.writes}`);
    step(view, 5);
    assert.equal(log.writes, 1, "no per-frame chatter");

    send(view, playback(TRACK.id, 40000));
    step(view, 3);
    assert.equal(floatingText(view).cur, "Quiet boats go home", "the last plain line");
    assert.equal(log.text, "Quiet boats go home", "announced");
    assert.equal(log.writes, 2, "once");
  } finally {
    view.restore();
  }
});
