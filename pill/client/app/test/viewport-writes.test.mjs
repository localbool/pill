// The shell's height (shell/viewport.ts) is written on the root only when it changes. Every write to the root's style or
// data, even of the value it already holds, has the browser match all of the app's style sheet again; on a desktop,
// where no keyboard ever comes up, a focus into the composer or out of it writes nothing and reads no layout. On a
// phone the keyboard coming up is still followed, once, and a stale height left on the root is still taken off.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

/** A root that counts what is written on it, and how often its layout is read. */
function rootEl() {
  const props = new Map();
  const r = { writes: 0, layoutReads: 0, dataset: {} };
  r.style = {
    getPropertyValue: (n) => props.get(n) ?? "",
    setProperty: (n, v) => (r.writes++, props.set(n, v)),
    removeProperty: (n) => (r.writes++, props.delete(n)),
  };
  r.hasAttribute = (a) => (a === "data-u-kb" && "uKb" in r.dataset) || (a === "data-u-kb-bar" && "uKbBar" in r.dataset);
  Object.defineProperty(r, "clientHeight", { get: () => (r.layoutReads++, win.innerHeight) });
  // A data attribute set or taken off is a write too.
  const data = r.dataset;
  r.dataset = new Proxy(data, {
    set: (t, k, v) => ((r.writes++, (t[k] = v)), true),
    deleteProperty: (t, k) => (k in t && r.writes++, delete t[k]),
  });
  return r;
}

const listeners = new Map();
const on = (type, fn) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);
const fire = (type) => (listeners.get(type) ?? []).forEach((f) => f(new Event(type)));
const root = rootEl();
const field = { matches: () => true, closest: () => null };
const body = { matches: () => false, closest: () => null };
const vv = { height: 900, offsetTop: 0, scale: 1, addEventListener: () => undefined };
const win = { innerHeight: 900, visualViewport: vv, scrollX: 0, scrollY: 0, scrollTo: () => undefined, addEventListener: () => undefined };
const doc = { documentElement: root, body, activeElement: body, addEventListener: on, querySelector: () => null, querySelectorAll: () => [] };
let frames = [];
globalThis.window = win;
globalThis.document = doc;
globalThis.requestAnimationFrame = (f) => (frames.push(f), frames.length);
const frame = () => {
  const now = frames;
  frames = [];
  for (const f of now) f(0);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The web: no native keyboard to ask (shell/viewport.ts reads the visual viewport alone).
const { startViewport } = await load("shell/viewport", { "./dock": "const KEYBOARD_UP_PX = 80;", "../platform": "const getPlatform = () => ({ kind: \"web\" });" });
startViewport();
frame();

test("on a desktop, a focus into the composer and out of it writes nothing on the root and reads no layout", async () => {
  const w = root.writes;
  const l = root.layoutReads;
  for (let i = 0; i < 5; i++) {
    doc.activeElement = field;
    fire("focusin");
    frame();
    doc.activeElement = body;
    fire("focusout");
    await sleep(420);
    frame();
  }
  assert.equal(root.writes - w, 0, "nothing written on the root");
  assert.equal(root.layoutReads - l, 0, "no layout read");
  assert.equal(root.style.getPropertyValue("--app-h"), "");
});

test("on a phone the keyboard coming up is written once, measured again unchanged writes nothing, and its going takes it off", () => {
  doc.activeElement = field;
  vv.height = 520;
  fire("focusin");
  frame();
  assert.equal(root.style.getPropertyValue("--app-h"), "520px");
  assert.equal(root.style.getPropertyValue("--kb"), "380px");
  assert.ok(root.hasAttribute("data-u-kb"), "the dock steps aside");
  const w = root.writes;
  for (let i = 0; i < 4; i++) {
    fire("focusin");
    frame();
  }
  assert.equal(root.writes - w, 0, "the same height measured again writes nothing");
  vv.height = 900;
  fire("focusin");
  frame();
  assert.equal(root.style.getPropertyValue("--app-h"), "");
  assert.equal(root.style.getPropertyValue("--kb"), "");
  assert.ok(!root.hasAttribute("data-u-kb"));
  doc.activeElement = body;
});

test("a stale height left on the root (the keyboard gone without a word) is still taken off", () => {
  root.style.setProperty("--app-h", "560px");
  fire("focusin");
  frame();
  assert.equal(root.style.getPropertyValue("--app-h"), "");
});
