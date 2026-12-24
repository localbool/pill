// A small stand-in DOM for the Sidebar Pages runtime tests: enough elements, events and windows to mount a Page's
// frame, run its bootstrap and draw a chart with no browser. Not a browser: what it does not model, the tests do not
// claim.

export class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
    this.defaultPrevented = false;
    this.stopped = false;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.stopped = true;
  }
  stopImmediatePropagation() {
    this.stopped = true;
    this.immediate = true;
  }
}

export class Target {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(e) {
    if (!e.target) e.target = this;
    for (const fn of Array.from(this.listeners.get(e.type) ?? [])) {
      fn(e);
      if (e.immediate) break;
    }
    return !e.defaultPrevented;
  }
  count(type) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

const matches = (el, sel) =>
  sel.split(",").some((s) => {
    s = s.trim();
    if (s.startsWith(".")) return el.classList.contains(s.slice(1));
    if (s.startsWith("[")) return el.hasAttribute(/^\[([^\]=:]+)/.exec(s)[1]);
    return el.tagName.toLowerCase() === s.toLowerCase();
  });

export class El extends Target {
  constructor(doc, tag) {
    super();
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this._text = "";
    this._html = "";
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
    const cls = new Set();
    this.classList = { add: (...c) => c.forEach((x) => cls.add(x)), contains: (c) => cls.has(c), remove: (c) => cls.delete(c) };
    Object.defineProperty(this, "className", { get: () => Array.from(cls).join(" "), set: (v) => (cls.clear(), String(v).split(/\s+/).filter(Boolean).forEach((x) => cls.add(x))) });
    this.clientWidth = 640;
    this.offsetHeight = 0;
    this.tabIndex = -1;
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) {
    return this.attrs.has(k);
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n.parentElement) n.remove();
      n.parentElement = this;
      this.children.push(n);
    }
  }
  remove() {
    const p = this.parentElement;
    if (p) p.children = p.children.filter((c) => c !== this);
    this.parentElement = null;
    this.dispatchEvent(new FakeEvent("removed"));
  }
  get isConnected() {
    let at = this;
    while (at.parentElement) at = at.parentElement;
    return at === this.ownerDocument.documentElement;
  }
  get childElementCount() {
    return this.children.length;
  }
  set textContent(v) {
    this.children = [];
    this._html = "";
    this._text = String(v);
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set innerHTML(v) {
    this.children = [];
    this._text = "";
    this._html = String(v);
  }
  get innerHTML() {
    return this._html;
  }
  closest(sel) {
    let at = this;
    while (at) {
      if (matches(at, sel)) return at;
      at = at.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => (matches(c, sel) && out.push(c), walk(c)));
    walk(this);
    return out;
  }
  get attributes() {
    return Array.from(this.attrs, ([name, value]) => ({ name, value }));
  }
  cloneNode(deep) {
    const c = new El(this.ownerDocument, this.tagName.toLowerCase());
    for (const [k, v] of this.attrs) c.attrs.set(k, v);
    c._text = this._text;
    c._html = this._html;
    if (deep) for (const ch of this.children) c.append(ch.cloneNode(true));
    return c;
  }
  get outerHTML() {
    const t = this.tagName.toLowerCase();
    const at = Array.from(this.attrs, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${t}${at}>${this._text}${this._html}${this.children.map((c) => c.outerHTML).join("")}</${t}>`;
  }
  getBoundingClientRect() {
    return { left: 10, top: 20, width: this.clientWidth, height: 30, bottom: 50, right: 10 + this.clientWidth };
  }
}

/**
 * A frame element. `src` and `srcdoc` are its attributes, as a browser reflects them (a Page's frame is given `src`,
 * the sandbox host page's address, and never `srcdoc`); `load()` is the browser finishing a document in it.
 */
export class Iframe extends El {
  constructor(doc) {
    super(doc, "iframe");
    this.contentWindow = new FrameWindow();
  }
  set src(v) {
    this.attrs.set("src", String(v));
  }
  get src() {
    return this.attrs.get("src") ?? "";
  }
  set srcdoc(v) {
    this.attrs.set("srcdoc", String(v));
  }
  get srcdoc() {
    return this.attrs.get("srcdoc") ?? "";
  }
  /** The browser loading the frame's document (the first time, or after it navigated). */
  load() {
    this.dispatchEvent(new FakeEvent("load"));
  }
}

/** A frame's window as the app sees it: what is posted to it, kept. */
export class FrameWindow {
  constructor() {
    this.posted = [];
  }
  postMessage(msg, origin) {
    this.posted.push({ msg: structuredClone(msg), origin });
  }
}

export class Doc extends Target {
  constructor() {
    super();
    this.documentElement = new El(this, "html");
    this.body = new El(this, "body");
    this.documentElement.append(this.body);
    this.created = [];
  }
  createElement(tag) {
    const el = tag === "iframe" ? new Iframe(this) : new El(this, tag);
    this.created.push(el);
    return el;
  }
  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel);
  }
}

/** A clock the test moves by hand. */
export function fakeClock() {
  let t = 1000;
  let n = 0;
  const timers = new Map();
  return {
    set(fn, ms) {
      const id = ++n;
      timers.set(id, { fn, at: t + ms });
      return id;
    },
    clear(id) {
      timers.delete(id);
    },
    now: () => t,
    advance(ms) {
      t += ms;
      for (const [id, tm] of Array.from(timers).sort((a, b) => a[1].at - b[1].at)) {
        if (tm.at <= t && timers.has(id)) {
          timers.delete(id);
          tm.fn();
        }
      }
    },
    get pending() {
      return timers.size;
    },
  };
}

export const flush = () => new Promise((r) => setTimeout(r, 0));
