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
function makeContext(ops) {
  const ctx = {
    canvas: null, filter: "", globalAlpha: 1, font: "", fillStyle: "", strokeStyle: "", lineWidth: 1,
    textAlign: "left", textBaseline: "alphabetic", globalCompositeOperation: "source-over",
    shadowBlur: 0, shadowColor: "", shadowOffsetX: 0, shadowOffsetY: 0, lineCap: "butt",
    lineJoin: "miter", miterLimit: 10, imageSmoothingEnabled: true, imageSmoothingQuality: "low",
    lineDashOffset: 0, direction: "ltr", letterSpacing: "0px", wordSpacing: "0px",
  };
  const methods = ["save", "restore", "translate", "scale", "rotate", "setTransform", "resetTransform",
    "transform", "beginPath", "closePath", "moveTo", "lineTo", "arc", "arcTo", "ellipse", "rect",
    "roundRect", "clip", "fill", "stroke", "fillRect", "strokeRect", "clearRect", "fillText",
    "strokeText", "drawImage", "putImageData", "createLinearGradient", "createRadialGradient",
    "createConicGradient", "createPattern", "quadraticCurveTo", "bezierCurveTo", "measureText",
    "setLineDash", "getLineDash", "createImageData", "getImageData", "isPointInPath",
    "isPointInStroke", "scrollPathIntoView", "reset"];
  for (const name of methods) {
    ctx[name] = (...args) => {
      ops.push([name, ...args]);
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

// A 2D path, as a canvas would take it: a view builds one for each rounded rect it fills.
class FakePath {
  rect() {} moveTo() {} lineTo() {} arc() {} arcTo() {} ellipse() {} closePath() {}
  bezierCurveTo() {} quadraticCurveTo() {} addPath() {}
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
