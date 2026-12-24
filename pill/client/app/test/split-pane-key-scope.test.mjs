// Wave N12 follow-up P2-7: two threads side by side (`[data-split-role="primary"|"secondary"]`, the one the member is in
// `[data-split-active]`) each listen on the document: the thread's scroll keys (thread/follow.ts) and the Escape that
// closes a panel over the pane (thread/ThreadLayout.tsx's LineageFrame, FileFrame and SearchFrame). A key pressed on
// the page itself, or in one pane, is only that pane's: the sibling keeps its place at the end, and its panel stays.
// One pane alone (no `data-split-role`) is as before. Run on a small stand-in page: no browser is loaded.

import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);

// ------------------------------------------------------------------------------------------- a stand-in page

/** `tag.a.b[attr][attr="v"]:not([attr])`, or several of them with commas: what these modules ask `closest` and `querySelector`. */
function matches(el, selector) {
  return selector.split(",").some((part) => {
    const m = /^([a-z]+)?((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)((?::not\(\[[\w-]+\]\))*)$/.exec(part.trim());
    assert.ok(m, `selector ${J(part)} is one the stand-in reads`);
    const [, tag, classes, attrs, nots] = m;
    if (tag && el.tagName !== tag) return false;
    for (const [, name] of nots.matchAll(/:not\(\[([\w-]+)\]\)/g)) if (el.hasAttribute(name)) return false;
    for (const c of classes.split(".").filter(Boolean)) if (!el.classList.contains(c)) return false;
    for (const [, name, value] of attrs.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (!el.hasAttribute(name)) return false;
      if (value !== undefined && el.getAttribute(name) !== value) return false;
    }
    return true;
  });
}

class FakeNode {
  parentNode = null;
  childNodes = [];
  listeners = new Map();
  get parentElement() {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === doc.documentElement;
  }
  append(...nodes) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
    }
    return this;
  }
  contains(n) {
    for (let c = n; c; c = c.parentNode) if (c === this) return true;
    return false;
  }
  addEventListener(type, f) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(f);
  }
  removeEventListener(type, f) {
    const all = this.listeners.get(type) ?? [];
    const at = all.indexOf(f);
    if (at >= 0) all.splice(at, 1);
  }
}

class FakeText extends FakeNode {}

class FakeElement extends FakeNode {
  constructor(tag, attrs = {}) {
    super();
    this.tagName = tag;
    this.attrs = new Map(Object.entries(attrs));
    const el = this;
    this.classList = {
      contains: (c) => (el.attrs.get("class") ?? "").split(/\s+/).includes(c),
    };
  }
  get children() {
    return this.childNodes.filter((n) => n instanceof FakeElement);
  }
  hasAttribute(n) {
    return this.attrs.has(n);
  }
  getAttribute(n) {
    return this.attrs.has(n) ? this.attrs.get(n) : null;
  }
  setAttribute(n, v) {
    this.attrs.set(n, String(v));
  }
  removeAttribute(n) {
    this.attrs.delete(n);
  }
  matches(s) {
    return matches(this, s);
  }
  closest(s) {
    for (let n = this; n instanceof FakeElement; n = n.parentNode) if (n.matches(s)) return n;
    return null;
  }
  querySelector(s) {
    for (const c of this.children) {
      if (c.matches(s)) return c;
      const deep = c.querySelector(s);
      if (deep) return deep;
    }
    return null;
  }
}

const el = (tag, attrs = {}, ...kids) => new FakeElement(tag, attrs).append(...kids);

const html = el("html");
const body = el("body");
html.append(body);
const doc = {
  documentElement: html,
  body,
  activeElement: body,
  listeners: new Map(),
  addEventListener: FakeNode.prototype.addEventListener,
  removeEventListener: FakeNode.prototype.removeEventListener,
  querySelector: (s) => (html.matches(s) ? html : html.querySelector(s)),
};

// What follow.ts and paneScope.ts read from the page.
globalThis.Node = FakeNode;
globalThis.Element = FakeElement;
globalThis.document = doc;
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
};
// Frames are never run: what is asserted is what a key does at once.
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
const winListeners = new Map();
globalThis.addEventListener ??= (t, f) => FakeNode.prototype.addEventListener.call({ listeners: winListeners }, t, f);
globalThis.removeEventListener ??= (t, f) => FakeNode.prototype.removeEventListener.call({ listeners: winListeners }, t, f);

/** A key pressed on `target`, heard by the document's listeners in the order they were added. */
function press(target, key, over = {}) {
  const e = { type: "keydown", key, target, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, preventedBy: null, ...over };
  let now = null;
  e.preventDefault = () => {
    e.defaultPrevented = true;
    e.preventedBy ??= now;
  };
  for (const f of [...(doc.listeners.get("keydown") ?? [])]) {
    now = f.who ?? f;
    f(e);
  }
  return e;
}

/** Empties the page: every pane taken off. */
function clearPage() {
  for (const n of body.childNodes) n.parentNode = null;
  body.childNodes = [];
  doc.activeElement = body;
  doc.listeners = new Map();
}

const setActive = (active, ...others) => {
  active?.setAttribute("data-split-active", "");
  for (const o of others) o.removeAttribute("data-split-active");
};

const { paneOwnsKey, isActiveSplitPane, SPLIT_PANE_SELECTOR } = await load("thread/paneScope");
const { createThreadFollow } = await load("thread/follow", {
  "solid-js": `import { onCleanup } from ${J(SOLID)};`,
  "../shell/scrollPassThrough": "const isPassedThroughWheel = () => false;",
});
const { composing } = await load("shell/inlineRename", { "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });" });

const torn = [];
afterEach(() => {
  for (const t of torn.splice(0)) t();
  clearPage();
});

// ------------------------------------------------------------------------------------------- paneOwnsKey

describe("paneOwnsKey: which split pane a document-level key belongs to", () => {
  /** Two panes as SplitWorkspace.tsx draws them, each with a thread's scroller and a word in it. */
  function two({ pickSlot = false } = {}) {
    const word = new FakeText();
    const pMsgs = el("div", { class: "msgs" }, el("p", {}, word));
    const sMsgs = el("div", { class: "msgs" });
    const primary = el("section", { class: "th pane", "data-split-role": "primary" }, pMsgs);
    const secondary = pickSlot ? el("section", { class: "sp-pick-slot", "data-split-role": "secondary" }, el("button", {})) : el("section", { class: "th pane", "data-split-role": "secondary" }, sMsgs);
    body.append(el("main", { class: "sp" }, primary, secondary));
    return { primary, secondary, pMsgs, sMsgs, word };
  }

  test("the selector is the split role; the active pane is any data-split-active but \"false\"", () => {
    assert.equal(SPLIT_PANE_SELECTOR, "[data-split-role]");
    const p = el("section", { "data-split-role": "primary" });
    assert.equal(isActiveSplitPane(p), false);
    p.setAttribute("data-split-active", "");
    assert.equal(isActiveSplitPane(p), true);
    p.setAttribute("data-split-active", "true");
    assert.equal(isActiveSplitPane(p), true);
    p.setAttribute("data-split-active", "false");
    assert.equal(isActiveSplitPane(p), false);
  });

  test("one pane alone (no data-split-role), or nothing mounted: every key is its own", () => {
    const msgs = el("div", { class: "msgs" });
    body.append(el("section", { class: "th pane" }, msgs));
    assert.equal(paneOwnsKey(msgs, { target: body }), true);
    assert.equal(paneOwnsKey(msgs, { target: html }), true);
    assert.equal(paneOwnsKey(undefined, { target: body }), true);
    assert.equal(paneOwnsKey(null, { target: body }), true);
    // A stand-in with no `closest` (a unit test's mock): as one pane alone.
    assert.equal(paneOwnsKey({}, { target: body }), true);
  });

  test("pressed on the page itself: the active pane's, primary or secondary", () => {
    const { primary, secondary, pMsgs, sMsgs } = two();
    setActive(secondary, primary);
    assert.equal(paneOwnsKey(pMsgs, { target: body }), false);
    assert.equal(paneOwnsKey(sMsgs, { target: body }), true);
    assert.equal(paneOwnsKey(sMsgs, { target: html }), true);
    setActive(primary, secondary);
    assert.equal(paneOwnsKey(pMsgs, { target: body }), true);
    assert.equal(paneOwnsKey(sMsgs, { target: body }), false);
    // Neither active ("false" is not active): neither pane takes a key pressed on the page.
    primary.setAttribute("data-split-active", "false");
    assert.equal(paneOwnsKey(pMsgs, { target: body }), false);
    assert.equal(paneOwnsKey(sMsgs, { target: body }), false);
  });

  test("pressed in a pane: that pane's, whichever is marked active", () => {
    const { primary, secondary, pMsgs, sMsgs } = two();
    setActive(secondary, primary);
    assert.equal(paneOwnsKey(pMsgs, { target: pMsgs }), true);
    assert.equal(paneOwnsKey(sMsgs, { target: pMsgs }), false);
    setActive(primary, secondary);
    assert.equal(paneOwnsKey(sMsgs, { target: sMsgs }), true);
    assert.equal(paneOwnsKey(pMsgs, { target: sMsgs }), false);
  });

  test("a text node pressed on is read by its element", () => {
    const { primary, secondary, pMsgs, sMsgs, word } = two();
    setActive(secondary, primary);
    assert.equal(paneOwnsKey(pMsgs, { target: word }), true);
    assert.equal(paneOwnsKey(sMsgs, { target: word }), false);
  });

  test("the focus in a pane (the key on the page itself): that pane's, whichever is marked active", () => {
    const { primary, secondary, pMsgs, sMsgs } = two();
    setActive(secondary, primary);
    const button = el("button", {});
    primary.append(button);
    doc.activeElement = button;
    assert.equal(paneOwnsKey(pMsgs, { target: body }), true);
    assert.equal(paneOwnsKey(sMsgs, { target: body }), false);
  });

  test("the secondary's picker active: a key on the page is not the primary's", () => {
    const { primary, secondary, pMsgs } = two({ pickSlot: true });
    setActive(secondary, primary);
    assert.equal(paneOwnsKey(pMsgs, { target: body }), false);
    assert.equal(paneOwnsKey(secondary.children[0], { target: body }), true);
  });
});

// ------------------------------------------------------------------------------------------- follow.ts

describe("follow.ts: a scroll key on the page scrolls only the active split pane's thread", () => {
  /** A thread's scroller (`.msgs`): 2000 tall in an 800 view, at its end. */
  function scroller() {
    const s = el("div", { class: "msgs" }, el("div", { class: "turn" }));
    Object.assign(s, { scrollHeight: 2000, clientHeight: 800, scrollTop: 1200 });
    return s;
  }
  /** A thread's follow on `s`, mounted as Thread.tsx mounts it: torn down after the test. */
  function follow(s) {
    let f;
    const dispose = solid.createRoot((d) => {
      f = createThreadFollow({ scroller: () => s, list: () => ({ capture() {}, scrolled() {}, resized() {} }) });
      return d;
    });
    f.opened(0);
    const off = f.mount();
    torn.push(() => (off?.(), dispose()));
    return f;
  }
  /** Two threads side by side. */
  function split() {
    const ps = scroller();
    const ss = scroller();
    const primary = el("section", { class: "th pane", "data-split-role": "primary" }, ps);
    const secondary = el("section", { class: "th pane", "data-split-role": "secondary" }, ss);
    body.append(el("main", { class: "sp" }, primary, secondary));
    return { primary, secondary, ps, ss, p: follow(ps), s: follow(ss) };
  }
  const untouched = (f, who) => {
    assert.equal(f.stuck, true, `${who}: still held at its end`);
    assert.equal(f.follows(), true, `${who}: still follows`);
    assert.equal(f.upAt, -Infinity, `${who}: no scroll up`);
    assert.equal(f.intent, -Infinity, `${who}: no input of the reader's`);
  };
  const wentUp = (f, who) => {
    assert.equal(f.stuck, false, `${who}: let go of its end`);
    assert.equal(f.follows(), false, `${who}: no longer follows`);
    assert.ok(Number.isFinite(f.upAt), `${who}: scrolled up just now`);
    assert.ok(Number.isFinite(f.intent), `${who}: the reader's input`);
  };
  const wentDown = (f, who) => {
    assert.equal(f.stuck, true, `${who}: held at its end`);
    assert.equal(f.upAt, -Infinity, `${who}: no scroll up`);
    assert.ok(Number.isFinite(f.intent), `${who}: the reader's input`);
  };

  const UP = [
    ["ArrowUp", {}],
    ["PageUp", {}],
    ["Home", {}],
    [" ", { shiftKey: true }],
  ];
  // Every key follow.ts scrolls on (SCROLL_KEYS), between UP and DOWN.
  const DOWN = [
    [" ", {}],
    ["ArrowDown", {}],
    ["PageDown", {}],
    ["End", {}],
  ];
  const name = (k, o) => (o.shiftKey ? "Shift+Space" : k === " " ? "Space" : k);

  for (const target of ["body", "documentElement"]) {
    for (const [k, o] of UP) {
      test(`${name(k, o)} on the ${target}, the secondary active: only the secondary scrolls up; swapped, only the primary`, () => {
        const { primary, secondary, p, s } = split();
        setActive(secondary, primary);
        press(doc[target], k, o);
        wentUp(s, "secondary");
        untouched(p, "primary");
      });
      test(`${name(k, o)} on the ${target}, the primary active: only the primary scrolls up`, () => {
        const { primary, secondary, p, s } = split();
        setActive(primary, secondary);
        press(doc[target], k, o);
        wentUp(p, "primary");
        untouched(s, "secondary");
      });
    }
    for (const [k, o] of DOWN) {
      test(`${name(k, o)} on the ${target}: only the active pane hears it`, () => {
        const { primary, secondary, p, s } = split();
        setActive(secondary, primary);
        press(doc[target], k, o);
        wentDown(s, "secondary");
        untouched(p, "primary");
      });
    }
  }

  test("swapping the active pane swaps whose keys they are", () => {
    const { primary, secondary, p, s } = split();
    setActive(secondary, primary);
    press(body, "ArrowUp");
    wentUp(s, "secondary");
    untouched(p, "primary");
    setActive(primary, secondary);
    s.stuck = true;
    s.upAt = -Infinity;
    s.intent = -Infinity;
    press(body, "PageUp");
    wentUp(p, "primary");
    untouched(s, "secondary");
  });

  test("the secondary's picker active: a key on the page never reaches the primary's thread", () => {
    const ps = scroller();
    const primary = el("section", { class: "th pane", "data-split-role": "primary" }, ps);
    const pick = el("section", { class: "sp-pick-slot", "data-split-role": "secondary", "data-split-active": "" }, el("input", {}));
    body.append(el("main", { class: "sp" }, primary, pick));
    const p = follow(ps);
    for (const [k, o] of [...UP, ...DOWN]) press(body, k, o);
    untouched(p, "primary");
  });

  test("a key pressed in a pane's own thread is that thread's, whichever pane is marked active", () => {
    const { primary, secondary, ps, p, s } = split();
    setActive(secondary, primary);
    press(ps.children[0], "ArrowUp");
    wentUp(p, "primary");
    untouched(s, "secondary");
  });

  test("a field, a menu or a button keeps its keys, as before", () => {
    const { primary, secondary, ss, p, s } = split();
    setActive(secondary, primary);
    const input = el("input", {});
    const menu = el("div", { role: "menu" });
    const button = el("button", {});
    // In the thread's own scroller, so the key is the thread's but for the widget's own (OWN_KEYS, Space on a button).
    ss.append(input, menu, button);
    press(input, "ArrowUp");
    press(menu, "ArrowUp");
    press(button, " ");
    untouched(s, "secondary");
    untouched(p, "primary");
  });

  test("one pane alone: a key on the page scrolls it, as before", () => {
    const ms = scroller();
    body.append(el("section", { class: "th pane" }, ms));
    const f = follow(ms);
    press(body, "ArrowUp");
    wentUp(f, "the one pane");
    const again = scroller();
    clearPage();
    body.append(el("section", { class: "th pane" }, again));
    const g = follow(again);
    press(html, "PageDown");
    wentDown(g, "the one pane");
  });
});

// ------------------------------------------------------------------------------------------- ThreadLayout.tsx

/** The source with comments taken out, so a comment never satisfies a check. */
const code = (rel) =>
  readFileSync(resolve(SRC, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** The `const onKey = (e: KeyboardEvent) => { … }` after `anchor`, as JavaScript (as frame-ime-escape.test.mjs reads it). */
function onKeyAfter(src, anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at >= 0, `anchor ${J(anchor)} is in the source`);
  const open = src.indexOf("const onKey = (e: KeyboardEvent) => {", at);
  assert.ok(open >= 0, `an Escape handler follows ${J(anchor)}`);
  let depth = 0;
  let i = src.indexOf("{", src.indexOf("=>", open));
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  const js = src.slice(open, i + 1).replace(/^const onKey = \(e: KeyboardEvent\) =>/, "(e) =>");
  assert.doesNotMatch(js, /\bas [A-Z]|: [A-Z][A-Za-z]+[,)]/, "no TypeScript left in the handler");
  return js;
}

const LAYOUT = code("thread/ThreadLayout.tsx");
const FRAMES = [
  { name: "LineageFrame", anchor: "export function LineageFrame(", box: "lnp", open: "over", shut: "closed" },
  { name: "FileFrame", anchor: "export function FileFrame(", box: "dlp", open: "over", shut: "beside" },
  { name: "SearchFrame", anchor: "export function SearchFrame(", box: "lnp tf-frame", open: "over", shut: "beside" },
];

describe("ThreadLayout.tsx: Escape closes only the active split pane's panel", () => {
  test("each frame checks its own box's pane, from the shared check", () => {
    assert.match(LAYOUT, /import \{ paneOwnsKey \} from "\.\/paneScope";/);
    for (const f of FRAMES) {
      const js = onKeyAfter(LAYOUT, f.anchor);
      assert.match(js, /if \(!paneOwnsKey\(box, e\)\) return;/, `${f.name} asks whose Escape it is`);
      // Its own panel's root is `box`.
      const from = LAYOUT.indexOf(f.anchor);
      const to = LAYOUT.indexOf("export function", from + 1);
      const fn = LAYOUT.slice(from, to < 0 ? undefined : to);
      assert.match(fn, /let box: HTMLDivElement \| undefined;/, `${f.name} binds box`);
      // However its attributes are laid out (one line, or one each), and whatever else its ref keeps beside `box`
      // (FileFrame's `dlp`, its transitions' element, #41670).
      assert.match(fn, new RegExp(`<div\\s+class="${f.box}"\\s+ref=\\{\\(el(?:: HTMLDivElement)?\\) => \\((?:\\(box = el\\)(?:, \\(\\w+ = el\\))*|box = el)\\)\\}`), `${f.name}'s .${f.box.replace(" ", ".")} is its box`);
    }
  });

  /**
   * One frame's real handler in a pane, added to the document's listeners (in the order panes are drawn): its mode
   * (`open` or `shut`), its box inside the pane, and how often it closed.
   */
  function frameIn(f, pane, mode = f.open) {
    const box = el("div", { class: f.box });
    pane.append(box);
    const state = { mode, closed: 0, box };
    const shut = () => void state.closed++;
    const props = { layout: { mode: () => state.mode, dismiss: shut }, onClose: shut };
    const onKey = new Function("composing", "props", "m", "close", "document", "Element", "box", "paneOwnsKey", `return ${onKeyAfter(LAYOUT, f.anchor)}`)(
      composing,
      props,
      () => state.mode,
      shut,
      doc,
      FakeElement,
      box,
      paneOwnsKey,
    );
    onKey.who = pane.getAttribute("data-split-role") ?? "single";
    doc.addEventListener("keydown", onKey);
    return state;
  }
  function split(f, { primaryMode = f.open, secondaryMode = f.open } = {}) {
    const primary = el("section", { class: "th pane", "data-split-role": "primary" });
    const secondary = el("section", { class: "th pane", "data-split-role": "secondary" });
    body.append(el("main", { class: "sp" }, primary, secondary));
    // Primary drawn (and listening) first.
    const p = frameIn(f, primary, primaryMode);
    const s = frameIn(f, secondary, secondaryMode);
    return { primary, secondary, p, s };
  }

  for (const f of FRAMES) {
    describe(f.name, () => {
      test("both panels open, the secondary active: Escape closes only the secondary's; the primary never prevents it", () => {
        const { primary, secondary, p, s } = split(f);
        setActive(secondary, primary);
        const e = press(body, "Escape");
        assert.equal(p.closed, 0, "the primary's panel stays");
        assert.equal(s.closed, 1, "the secondary's closes");
        assert.equal(e.preventedBy, "secondary", "prevented by the secondary, not the primary");
      });

      test("both open, pressed inside the secondary's panel while the primary is marked active: the secondary's", () => {
        const { primary, secondary, p, s } = split(f);
        setActive(primary, secondary);
        const inside = el("button", {});
        s.box.append(inside);
        const e = press(inside, "Escape");
        assert.equal(p.closed, 0);
        assert.equal(s.closed, 1);
        assert.equal(e.preventedBy, "secondary");
      });

      test("only the primary's panel open, the secondary active: Escape closes neither and is not prevented", () => {
        const { primary, secondary, p, s } = split(f, { secondaryMode: f.shut });
        setActive(secondary, primary);
        const e = press(body, "Escape");
        assert.equal(p.closed, 0);
        assert.equal(s.closed, 0);
        assert.equal(e.defaultPrevented, false);
      });

      test("the active pane switched back to the primary: Escape closes the primary's", () => {
        const { primary, secondary, p, s } = split(f);
        setActive(secondary, primary);
        press(body, "Escape");
        setActive(primary, secondary);
        s.mode = f.shut;
        const e = press(body, "Escape");
        assert.equal(p.closed, 1);
        assert.equal(s.closed, 1, "the secondary's closed once, before");
        assert.equal(e.preventedBy, "primary");
      });

      test("one pane alone: Escape closes its panel, as before", () => {
        const pane = el("section", { class: "th pane" });
        body.append(pane);
        const one = frameIn(f, pane);
        const e = press(body, "Escape");
        assert.equal(one.closed, 1);
        assert.equal(e.defaultPrevented, true);
      });

      test("a menu or a modal dialog already closed, seen leaving, takes no Escape: the panel closes", () => {
        const { primary, secondary, s } = split(f);
        setActive(secondary, primary);
        let taken = 0;
        for (const attrs of [{ role: "menu", "data-closed": "" }, { role: "dialog", "aria-modal": "true", "data-closed": "" }]) {
          const over = el("div", attrs);
          body.append(over);
          const e = press(body, "Escape");
          assert.equal(e.defaultPrevented, true, J(attrs));
          assert.equal(s.closed, ++taken, J(attrs));
          body.childNodes.splice(body.childNodes.indexOf(over), 1);
          over.parentNode = null;
        }
      });

      test("a menu, a modal dialog or an input method's Escape still comes first", () => {
        const { primary, secondary, p, s } = split(f);
        setActive(secondary, primary);
        for (const attrs of [{ role: "menu" }, { role: "dialog", "aria-modal": "true" }]) {
          const over = el("div", attrs);
          body.append(over);
          const e = press(body, "Escape");
          assert.equal(e.defaultPrevented, false, `${J(attrs)} takes it`);
          body.childNodes.splice(body.childNodes.indexOf(over), 1);
          over.parentNode = null;
        }
        for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
          const e = press(body, "Escape", ime);
          assert.equal(e.defaultPrevented, false, `${J(ime)} is the input method's`);
        }
        assert.equal(p.closed, 0);
        assert.equal(s.closed, 0);
      });
    });
  }

  test("SearchFrame: Escape in the active pane's Find bar is Find's own (it closes Find), never either panel's", () => {
    const f = FRAMES[2];
    const { primary, secondary, p, s } = split(f);
    setActive(secondary, primary);
    const bar = el("div", { class: "tf-bar" });
    const field = el("input", {});
    bar.append(field);
    secondary.append(bar);
    const e = press(field, "Escape");
    assert.equal(p.closed, 0);
    assert.equal(s.closed, 0);
    assert.equal(e.defaultPrevented, false);
  });
});

// ------------------------------------------------------------------------------------------- SessionScreenshotStrip.tsx

const SSP = code("thread/SessionScreenshotStrip.tsx");
const SSP_ANCHOR = "export function SessionScreenshotStrip(";

describe("SessionScreenshotStrip.tsx: Escape closes only the active split pane's screenshots", () => {
  test("it checks its own strip's pane and the input method, from the shared checks, before its enlarged frame", () => {
    assert.match(SSP, /import \{ composing \} from "\.\.\/shell\/inlineRename";/);
    assert.match(SSP, /import \{ paneOwnsKey \} from "\.\/paneScope";/);
    assert.match(SSP, /let box: HTMLDivElement \| undefined;/, "binds box");
    assert.ok(SSP.includes('<div class="lnp ssp" ref={(el) => (box = el)}'), "the .lnp.ssp strip is its box");
    const js = onKeyAfter(SSP, SSP_ANCHOR);
    assert.match(js, /if \(e\.key !== "Escape" \|\| e\.defaultPrevented \|\| composing\(e\)\) return;/);
    assert.match(js, /if \(!paneOwnsKey\(box, e\)\) return;/, "asks whose Escape it is");
    assert.ok(js.indexOf("paneOwnsKey(box, e)") < js.indexOf("if (big())"), "before the enlarged frame closes");
  });

  /**
   * One strip's real handler in a pane, added to the document's listeners (in the order panes are drawn): its mode
   * (`over`, `sheet` or `beside`), whether its frame is enlarged, its box inside the pane, and what it closed.
   */
  function stripIn(pane, { mode = "over", big = false } = {}) {
    const box = el("div", { class: "lnp ssp" });
    pane.append(box);
    const state = { mode, big, closed: 0, closedBig: 0, box };
    const props = { onClose: () => void state.closed++ };
    const closeBig = () => {
      state.big = false;
      state.closedBig++;
    };
    const onKey = new Function("composing", "props", "document", "box", "paneOwnsKey", "big", "closeBig", "mode", `return ${onKeyAfter(SSP, SSP_ANCHOR)}`)(
      composing,
      props,
      doc,
      box,
      paneOwnsKey,
      () => state.big,
      closeBig,
      () => state.mode,
    );
    onKey.who = pane.getAttribute("data-split-role") ?? "single";
    doc.addEventListener("keydown", onKey);
    return state;
  }
  /** Two threads side by side, each with its strip (or none, for `null`): the primary drawn (and listening) first. */
  function split({ primary: po = {}, secondary: so = {} } = {}) {
    const primary = el("section", { class: "th pane", "data-split-role": "primary" });
    const secondary = el("section", { class: "th pane", "data-split-role": "secondary" });
    body.append(el("main", { class: "sp" }, primary, secondary));
    const p = po && stripIn(primary, po);
    const s = so && stripIn(secondary, so);
    return { primary, secondary, p, s };
  }

  test("both strips open, the secondary active: Escape closes only the secondary's; the primary never prevents it", () => {
    const { primary, secondary, p, s } = split();
    setActive(secondary, primary);
    const e = press(body, "Escape");
    assert.equal(p.closed, 0, "the primary's strip stays");
    assert.equal(s.closed, 1, "the secondary's closes");
    assert.equal(e.preventedBy, "secondary", "prevented by the secondary, not the primary");
  });

  test("both open, pressed inside the secondary's strip while the primary is marked active: the secondary's", () => {
    const { primary, secondary, p, s } = split();
    setActive(primary, secondary);
    const inside = el("button", {});
    s.box.append(inside);
    const e = press(inside, "Escape");
    assert.equal(p.closed, 0);
    assert.equal(s.closed, 1);
    assert.equal(e.preventedBy, "secondary");
  });

  test("only the primary's strip open, the secondary active: Escape closes neither and is not prevented", () => {
    for (const so of [null, { mode: "beside" }]) {
      const { primary, secondary, p, s } = split({ secondary: so });
      setActive(secondary, primary);
      const e = press(body, "Escape");
      assert.equal(p.closed, 0, `${J(so)}: the primary's strip stays`);
      if (s) assert.equal(s.closed, 0, `${J(so)}: a strip beside is not closed by Escape`);
      assert.equal(e.defaultPrevented, false, J(so));
      clearPage();
    }
  });

  test("the active pane switched back to the primary: Escape closes the primary's", () => {
    const { primary, secondary, p, s } = split();
    setActive(secondary, primary);
    press(body, "Escape");
    setActive(primary, secondary);
    s.mode = "beside";
    const e = press(body, "Escape");
    assert.equal(p.closed, 1);
    assert.equal(s.closed, 1, "the secondary's closed once, before");
    assert.equal(e.preventedBy, "primary");
  });

  test("one pane alone: Escape closes its enlarged frame, then its strip, as before", () => {
    const pane = el("section", { class: "th pane" });
    body.append(pane);
    const one = stripIn(pane, { big: true });
    const first = press(body, "Escape");
    assert.equal(one.closedBig, 1);
    assert.equal(one.closed, 0);
    assert.equal(first.defaultPrevented, true);
    const e = press(body, "Escape");
    assert.equal(one.closedBig, 1);
    assert.equal(one.closed, 1);
    assert.equal(e.defaultPrevented, true);
  });

  test("a menu, a modal dialog or an input method's Escape still comes first", () => {
    const { primary, secondary, p, s } = split();
    setActive(secondary, primary);
    for (const [tag, attrs] of [["div", { role: "menu" }], ["div", { role: "dialog", "aria-modal": "true" }], ["dialog", { open: "" }]]) {
      const over = el(tag, attrs);
      body.append(over);
      const e = press(body, "Escape");
      assert.equal(e.defaultPrevented, false, `${tag} ${J(attrs)} takes it`);
      body.childNodes.splice(body.childNodes.indexOf(over), 1);
      over.parentNode = null;
    }
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      const e = press(body, "Escape", ime);
      assert.equal(e.defaultPrevented, false, `${J(ime)} is the input method's`);
    }
    assert.equal(p.closed, 0);
    assert.equal(s.closed, 0);
  });

  test("the primary's frame enlarged (over or beside), the secondary active: the primary's stays; the secondary's strip closes", () => {
    for (const mode of ["over", "beside"]) {
      const { primary, secondary, p, s } = split({ primary: { mode, big: true } });
      setActive(secondary, primary);
      const e = press(body, "Escape");
      assert.equal(p.big, true, `${mode}: the primary's enlarged frame stays`);
      assert.equal(p.closedBig, 0, mode);
      assert.equal(p.closed, 0, mode);
      assert.equal(s.closed, 1, `${mode}: the secondary's strip closes`);
      assert.equal(e.preventedBy, "secondary", mode);
      clearPage();
    }
  });

  test("the primary's frame enlarged, the secondary's strip beside and active: Escape closes neither", () => {
    const { primary, secondary, p, s } = split({ primary: { mode: "beside", big: true }, secondary: { mode: "beside" } });
    setActive(secondary, primary);
    const e = press(body, "Escape");
    assert.equal(p.big, true);
    assert.equal(p.closedBig, 0);
    assert.equal(p.closed, 0);
    assert.equal(s.closed, 0);
    assert.equal(e.defaultPrevented, false);
  });

  test("the active pane's frame enlarged: a composing Escape closes nothing; a plain one closes that frame alone", () => {
    for (const mode of ["over", "beside"]) {
      const { primary, secondary, p, s } = split({ primary: { mode, big: true }, secondary: { mode, big: true } });
      setActive(secondary, primary);
      for (const ime of [{ isComposing: true }, { keyCode: 229 }, { isComposing: true, keyCode: 229 }]) {
        const e = press(body, "Escape", ime);
        assert.equal(e.defaultPrevented, false, `${mode} ${J(ime)} is the input method's`);
        assert.equal(s.big, true, `${mode} ${J(ime)}: the secondary's enlarged frame stays`);
      }
      const e = press(body, "Escape");
      assert.equal(s.closedBig, 1, `${mode}: the secondary's enlarged frame closes`);
      assert.equal(s.closed, 0, `${mode}: the secondary's strip stays`);
      assert.equal(p.big, true, `${mode}: the primary's enlarged frame stays`);
      assert.equal(p.closedBig, 0, mode);
      assert.equal(p.closed, 0, mode);
      assert.equal(e.preventedBy, "secondary", mode);
      clearPage();
    }
  });
});
