// Every `<video>` the app shows is made in the live `document` (`media/nativeVideo.ts`), never cloned from a JSX
// template: iOS 27 / Safari 27 gives a video cloned from a `<template>` the inert template document's lazy-load observer
// and draws it black for good while its sound plays (waves/active #22036, WebKit 323213 / 320979, Solid #2969).
//
//   - No `.tsx` under `src/` writes a `<video>` in JSX; each of the four places that show one makes it here.
//   - `createNativeVideo` makes it with `document.createElement`, sets what a JSX `<video>` was given (attributes,
//     `playsInline`, AirPlay denied, `muted`, `preload`), follows the reactive ones, adds every `on…` handler as the
//     element's own listener before its address is set (so `e.currentTarget` is the video, and a silent re-mint's
//     `stopImmediatePropagation()` keeps a later listener, Video.js's, from hearing it), gives `ref` the element, and
//     takes its listeners off when its scope ends.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const nv = await load("media/nativeVideo", { "solid-js": `import { createEffect, onCleanup, untrack } from ${JSON.stringify(SOLID)};` });

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 5) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}

/** Every `.tsx` under `src/`. */
function tsxFiles(dir = SRC, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

/** Source with its comments taken out, so a comment naming `<video>` is not a JSX one. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("no .tsx under src/ writes a <video> in JSX: each is made in the live document", () => {
  const found = [];
  for (const f of tsxFiles()) {
    const text = code(readFileSync(f, "utf8"));
    for (const m of text.matchAll(/<video(?=[\s/>])/g)) found.push(`${relative(SRC, f)}@${m.index}`);
  }
  assert.deepEqual(found, [], "a JSX <video> is a template's clone, which iOS 27 draws black");
});

test("the three places that show a video make it with createNativeVideo", () => {
  // Review shows no video any more: a clip opens in the Deliverable Overlay, in the media adapter's player.
  assert.doesNotMatch(code(readFileSync(resolve(SRC, "review/Review.tsx"), "utf8")), /createNativeVideo|<video/);
  const sites = {
    "deliverables/adapters/MediaAdapter.tsx": 1,
    "asks/AskAttached.tsx": 1,
    "asks/ReviewBlocks.tsx": 2,
  };
  for (const [file, n] of Object.entries(sites)) {
    const text = code(readFileSync(resolve(SRC, file), "utf8"));
    assert.match(text, /import \{ createNativeVideo \} from "(\.\.\/)+media\/nativeVideo";/, file);
    assert.equal([...text.matchAll(/createNativeVideo\(\{/g)].length, n, file);
  }
  const media = code(readFileSync(resolve(SRC, "deliverables/adapters/MediaAdapter.tsx"), "utf8"));
  // The player's: its events (the re-mint's error among them), Video.js's controls followed, AirPlay denied.
  assert.match(media, /createNativeVideo\(\{\s*\.\.\.m\.events,\s*ref: \(v\) => m\.setEl\(v\),/);
  assert.match(media, /controls: glimpse \? undefined : \(\) => skin\(\) === "off"/);
  assert.match(media, /playsInline: true,\s*disableRemotePlayback: true,\s*muted: glimpse,/);
  assert.match(media, /<video-skin[\s\S]*?class="dla-vjs-skin">\s*\{media\(\)\}\s*<\/video-skin>/, "Video.js's skin still holds the video");
});

// ------------------------------------------------------------------------------------------ a document, faked

class FakeVideo {
  constructor(doc) {
    this.ownerDocument = doc;
    this.localName = "video";
    this.attrs = new Map();
    this.listeners = [];
    this.log = [];
    this.controls = false;
    this.hidden = false;
    this.muted = false;
    this.playsInline = false;
  }
  setAttribute(n, v) {
    this.log.push(`attr:${n}`);
    this.attrs.set(n, String(v));
  }
  getAttribute(n) {
    return this.attrs.has(n) ? this.attrs.get(n) : null;
  }
  hasAttribute(n) {
    return this.attrs.has(n);
  }
  removeAttribute(n) {
    this.log.push(`rm:${n}`);
    this.attrs.delete(n);
  }
  addEventListener(type, fn) {
    this.log.push(`on:${type}`);
    this.listeners.push([type, fn]);
  }
  removeEventListener(type, fn) {
    this.listeners = this.listeners.filter(([t, f]) => !(t === type && f === fn));
  }
  /** Raises `type` as the browser does: each listener in order, until one stops the rest. */
  raise(type) {
    let stopped = false;
    const e = { type, currentTarget: this, target: this, stopImmediatePropagation: () => void (stopped = true) };
    for (const [t, fn] of [...this.listeners]) {
      if (t !== type) continue;
      fn(e);
      if (stopped) break;
    }
    return e;
  }
}

function fakeDocument() {
  const made = [];
  const doc = {
    createElement(tag) {
      const el = new FakeVideo(doc);
      made.push([tag, el]);
      return el;
    },
  };
  globalThis.document = doc;
  return { doc, made };
}

test("createNativeVideo makes the <video> in the live document and sets what a JSX one was given", () => {
  const { doc, made } = fakeDocument();
  let ref = null;
  const dispose = solid.createRoot((d) => {
    nv.createNativeVideo({ class: "dla-video", src: "https://hub.tail/files/stream/ab", playsInline: true, disableRemotePlayback: true, muted: true, preload: "metadata", "aria-label": "clip.mp4", ref: (v) => (ref = v) });
    return d;
  });
  assert.equal(made.length, 1);
  const [tag, el] = made[0];
  assert.equal(tag, "video");
  assert.equal(el.ownerDocument, doc, "the page's own document, never a template's");
  assert.equal(ref, el, "ref is given the element");
  assert.equal(el.getAttribute("class"), "dla-video");
  assert.equal(el.getAttribute("src"), "https://hub.tail/files/stream/ab");
  assert.equal(el.getAttribute("playsinline"), "");
  assert.equal(el.getAttribute("webkit-playsinline"), "");
  assert.equal(el.playsInline, true);
  assert.equal(el.getAttribute("disableremoteplayback"), "");
  assert.equal(el.getAttribute("x-webkit-airplay"), "deny");
  assert.equal(el.disableRemotePlayback, true);
  assert.equal(el.getAttribute("muted"), "");
  assert.equal(el.muted, true);
  assert.equal(el.getAttribute("preload"), "metadata");
  assert.equal(el.getAttribute("aria-label"), "clip.mp4");
  assert.equal(el.controls, false);
  dispose();
});

test("a video asked for none of them has no playsinline, AirPlay word, muted or controls", () => {
  const { made } = fakeDocument();
  const dispose = solid.createRoot((d) => (nv.createNativeVideo({ src: "blob:x" }), d));
  const el = made[0][1];
  for (const a of ["playsinline", "webkit-playsinline", "disableremoteplayback", "x-webkit-airplay", "muted", "class", "aria-label", "preload"]) assert.equal(el.hasAttribute(a), false, a);
  assert.equal(el.playsInline, false);
  assert.equal(el.muted, false);
  dispose();
});

test("the reactive ones are followed: src, class, controls, hidden and aria-label", async () => {
  const { made } = fakeDocument();
  const [src, setSrc] = solid.createSignal("https://a/1", { ownedWrite: true });
  const [skin, setSkin] = solid.createSignal("wait", { ownedWrite: true });
  const [broken, setBroken] = solid.createSignal(false, { ownedWrite: true });
  const [name, setName] = solid.createSignal("one.mp4", { ownedWrite: true });
  const dispose = solid.createRoot((d) => {
    nv.createNativeVideo({ src, controls: () => skin() === "off", hidden: broken, "aria-label": name, class: () => "v" });
    return d;
  });
  const el = made[0][1];
  await settle();
  assert.equal(el.getAttribute("src"), "https://a/1");
  assert.equal(el.controls, false);
  assert.equal(el.hidden, false);
  setSkin("off");
  setBroken(true);
  setName("two.mp4");
  setSrc("https://a/2");
  await settle();
  assert.equal(el.controls, true, "the browser's own controls once Video.js could not be read");
  assert.equal(el.hidden, true);
  assert.equal(el.getAttribute("aria-label"), "two.mp4");
  assert.equal(el.getAttribute("src"), "https://a/2");
  assert.equal(made.length, 1, "the same element, never a new one");
  setSrc(null);
  await settle();
  assert.equal(el.hasAttribute("src"), false, "no address: none set");
  dispose();
});

test("an address the element was given since (a re-arm's) is kept while the one followed is the same", async () => {
  const { made } = fakeDocument();
  const [src] = solid.createSignal("https://a/1", { ownedWrite: true });
  const [noting, setNoting] = solid.createSignal(false, { ownedWrite: true });
  const dispose = solid.createRoot((d) => (nv.createNativeVideo({ src, controls: () => !noting() }), d));
  const el = made[0][1];
  await settle();
  el.setAttribute("src", "https://a/fresh");
  setNoting(true);
  await settle();
  assert.equal(el.getAttribute("src"), "https://a/fresh", "nothing set it back");
  assert.equal(el.controls, false);
  dispose();
});

test("handlers are the element's own listeners, added before its address, and go with their scope", () => {
  const { made } = fakeDocument();
  const heard = [];
  const dispose = solid.createRoot((d) => {
    nv.createNativeVideo({
      src: "https://a/1",
      onTimeUpdate: (e) => heard.push(["timeupdate", e.currentTarget]),
      onLoadedMetadata: (e) => heard.push(["loadedmetadata", e.currentTarget]),
      onDurationChange: (e) => heard.push(["durationchange", e.currentTarget]),
      onError: (e) => heard.push(["error", e.currentTarget]),
      onCanPlay: (e) => heard.push(["canplay", e.currentTarget]),
    });
    return d;
  });
  const el = made[0][1];
  const firstSrc = el.log.indexOf("attr:src");
  for (const type of ["timeupdate", "loadedmetadata", "durationchange", "error", "canplay"]) {
    const at = el.log.indexOf(`on:${type}`);
    assert.ok(at >= 0 && at < firstSrc, `${type} is heard before the address is set`);
    el.raise(type);
  }
  assert.deepEqual(heard.map(([t, c]) => [t, c === el]), [["timeupdate", true], ["loadedmetadata", true], ["durationchange", true], ["error", true], ["canplay", true]]);
  dispose();
  assert.equal(el.listeners.length, 0, "no listener left once its scope ends");
});

test("a silent re-mint's stopImmediatePropagation keeps a listener added after (Video.js's) from hearing the error", () => {
  const { made } = fakeDocument();
  let ours = 0;
  const dispose = solid.createRoot((d) => {
    nv.createNativeVideo({ src: "https://a/1", onError: (e) => (ours++, e.stopImmediatePropagation()) });
    return d;
  });
  const el = made[0][1];
  let player = 0;
  el.addEventListener("error", () => player++);
  el.raise("error");
  assert.equal(ours, 1);
  assert.equal(player, 0, "the player never hears an error mended here");
  dispose();
});

test("eventOf names events as Solid does", () => {
  assert.equal(nv.eventOf("onTimeUpdate"), "timeupdate");
  assert.equal(nv.eventOf("onLoadedMetadata"), "loadedmetadata");
  assert.equal(nv.eventOf("onError"), "error");
  assert.equal(nv.eventOf("one"), null);
  assert.equal(nv.eventOf("preload"), null);
});
