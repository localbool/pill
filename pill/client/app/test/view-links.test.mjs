// A web page a View opens outside Pill (Kit 3 W6, `pill.open({ kind: "url", id })`, `view_open_links`), part by part:
// the frame's bootstrap says each press the browser itself made, once; the bridge takes one `https://` address for each
// press; the host asks for the hub's word and the browser's own; the member is asked, `Open github.com?`, and what they
// always allow is kept for them, the View and the host, for as long as the same author publishes the View. The whole of
// it in a real browser: view-links-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";
import { Doc, El, FakeEvent, Target, fakeClock, flush } from "./sidebar-pages-dom.mjs";
import { FakeChannel, FakePort } from "./sidebar-pages-port.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const { Bridge, linkUrl, OPEN_NEEDS_PRESS } = await load("sidebar-pages/bridge");
const { frameScript } = await load("sidebar-pages/frame");
const { OPEN_URL_MOST, PRESS_MS } = await load("sidebar-pages/types");
const L = await load("views/links");
const { viewOf } = await load("views/model");
const PR = "https://github.com/pill-tech/pill/pull/203?tab=files#diff";

// ------------------------------------------------------------------------------------------------ the address

test("an address is https alone, with no name, password, space or unseen character, 2,000 characters at most", () => {
  assert.equal(linkUrl(PR), PR);
  assert.equal(linkUrl("HTTPS://GitHub.com:443"), "https://github.com/", "as the browser reads it");
  assert.equal(linkUrl("https://example.com:8443/a"), "https://example.com:8443/a");
  const most = `https://e.com/${"a".repeat(OPEN_URL_MOST - 14)}`;
  assert.equal(linkUrl(most).length, 2000);
  const refused = {
    "another scheme": ["http://github.com", "javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<p>", "file:///etc/passwd", "blob:https://github.com/1", "mailto:a@example.com", "tel:+15550100", "pill://open", "ftp://example.com", "//github.com", "github.com", "intent://x#Intent;end"],
    "a name or a password": ["https://github.com@evil.example/", "https://user:pass@example.com/", "https://:@example.com/", "https://@example.com/", "https://user%40x@example.com"],
    "too long": [`${most}a`, `https://e.com/${"é".repeat(1000)}`],
    "space and what is not seen": [` ${PR}`, `${PR} `, "https://git hub.com", "https://github.com/a b", "https://git\thub.com", "https://github.com/\n", "java\nscript:alert(1)", "https://github.com/\u0000", "https://github.com/\u007f", "https://github.com/\u0085", "https://github.com/\u00a0", "https://github.com/\u202egnp.exe", "https://git\u200bhub.com", "https://git\u00adhub.com", "https://github.com/\ufeff", "https://github.com/\ud800"],
    "no host, or a slash for one": ["https://", "https:///github.com", "https:github.com", "https:/github.com", "https:\\\\github.com", "https://github.com\\@evil.example", "https://?q", "https://#a", "https://[::1", "https://exa%mple.com"],
    "no text": [undefined, null, 5, {}, [PR], ""],
  };
  for (const [why, list] of Object.entries(refused)) for (const v of list) assert.throws(() => linkUrl(v), { code: "bad_args" }, `${why}: ${JSON.stringify(v)}`);
});

test("a host in another script, or written another way, is said as what is opened: ASCII alone", () => {
  assert.equal(linkUrl("https://gіthub.com/login"), "https://xn--gthub-n2e.com/login", "a Cyrillic i");
  for (const [given, host] of [["https://münchen.example/ü", "xn--mnchen-3ya.example"], ["https://ｇｉｔｈｕｂ.com", "github.com"], ["https://%67ithub.com", "github.com"], ["https://0x7f.1/", "127.0.0.1"], ["https://例え.jp/パス?q=値#節", "xn--r8jz45g.jp"]]) {
    const url = linkUrl(given);
    assert.equal(new URL(url).host, host);
    assert.match(url, /^[\x21-\x7e]+$/, given);
  }
});

// ------------------------------------------------------------------------------------------------ the bridge: a press

function rig(host) {
  const win = {};
  const clock = fakeClock();
  const b = new Bridge({ token: "ab".repeat(16), source: () => win, host, clock });
  const ch = new FakeChannel();
  assert.equal(b.handle({ source: win, data: { pill: "ab".repeat(16), t: "hello", kit: 3 }, ports: [ch.port2] }), true);
  let n = 0;
  const say = (data) => ch.port2.onmessage?.({ data: structuredClone(data) });
  const open = async (id, kind = "url") => {
    const at = ++n;
    say({ t: "call", id: at, m: "open", a: [{ kind, id }] });
    await flush();
    const r = ch.port2.sent.find((m) => m.t === "reply" && m.id === at);
    return r.ok ? r.value : `${r.error.code}: ${r.error.message}`;
  };
  return { b, clock, say, open, press: () => say({ t: "press" }) };
}

test("the bridge opens one web page for each press in the View, within 5 s of it, and the rest of Pill as ever", async () => {
  const got = [];
  const { open, press, clock } = rig({ open: (t) => (got.push(t), t.kind === "url" ? true : undefined) });
  const NO = `bad_args: pill.open: expected ${OPEN_NEEDS_PRESS}`;
  assert.equal(await open(PR), NO, "on load, or from a timer");
  press();
  assert.equal(await open("http://github.com"), "bad_args: pill.open: expected `id` as an https:// address of at most 2000 characters, with no space, name or password in it");
  assert.equal(await open(PR), true, "an address refused spends no press");
  assert.equal(await open(PR), NO, "a second one for the same press");
  press();
  clock.advance(PRESS_MS + 1);
  assert.equal(await open(PR), NO, "a press long over");
  press();
  clock.advance(PRESS_MS - 10);
  assert.equal(await open(`${PR}2`), true);
  assert.equal(await open("thr_1", "thread"), null, "a thread needs none");
  assert.deepEqual(got, [{ kind: "url", id: PR }, { kind: "url", id: `${PR}2` }, { kind: "thread", id: "thr_1" }]);
  assert.match(await open("x".repeat(201), "thread"), /^bad_args/, "any other kind keeps its own most");
  assert.equal(await open(PR), NO);
});

// ------------------------------------------------------------------------------------------------ the frame: whose press

/** A browser's own event: what is read of it is a getter of its class, as a browser has it, which a View may redefine. */
class Ui extends FakeEvent {
  constructor(type, { detail = 0, ...init } = {}) {
    super(type, { isTrusted: true, target: null, ...init });
    this._detail = detail;
    this._source = init.source;
  }
  get detail() {
    return this._detail;
  }
}
class Key extends Ui {
  constructor(type, { key = "a", repeat = false, ...init } = {}) {
    super(type, init);
    this._key = key;
    this._repeat = repeat;
  }
  get key() {
    return this._key;
  }
  get repeat() {
    return this._repeat;
  }
}

/** A View's frame booted in a realm of its own; `without`: classes its browser does not have. */
function framed(without = []) {
  const doc = new Doc();
  const script = doc.createElement("script");
  doc.documentElement.append(script);
  doc.currentScript = script;
  const posts = [];
  const events = new Target();
  const defined = new Map();
  // Each its own class, so what a View does to one is not done to the next test's.
  const kinds = { UIEvent: class extends Ui {}, KeyboardEvent: class extends Key {}, MouseEvent: class { get mozInputSource() { return this._source; } } };
  for (const [name, from] of [["UIEvent", Ui], ["KeyboardEvent", Key]])
    for (const k of ["detail", "key", "repeat"]) {
      const d = Object.getOwnPropertyDescriptor(from.prototype, k);
      if (d) Object.defineProperty(kinds[name].prototype, k, d);
    }
  const g = {
    document: doc, parent: { postMessage: (m, o, transfer) => posts.push({ m, transfer }) }, console: { error() {}, warn() {}, log() {} }, scrollY: 0, innerWidth: 390, innerHeight: 800,
    scrollTo() {}, requestAnimationFrame: () => 1, CSS: { escape: (x) => x }, Element: El, HTMLElement: class {}, customElements: { get: (n) => defined.get(n), define: (n, c) => defined.set(n, c) },
    MessageChannel: FakeChannel, MessagePort: FakePort, addEventListener: (t, f, o) => events.addEventListener(t, f, o), removeEventListener() {}, dispatchEvent: (e) => events.dispatchEvent(e),
    setTimeout, clearTimeout, DOMException, Event: FakeEvent, structuredClone, ...kinds,
  };
  for (const name of without) delete g[name];
  const ctx = vm.createContext(g);
  vm.runInContext("window = globalThis;", ctx);
  vm.runInContext(frameScript({ token: "cd".repeat(16), kit: 3, mode: "dark", frame: "desk", pointer: "fine", scrollY: 0 }), ctx);
  const port = posts[0].transfer[0].other;
  /** Fires each event as the browser would: one string of them in one task, each string in a task of its own. */
  const presses = async (...tasks) => {
    const was = port.sent.filter((m) => m.t === "press").length;
    for (const task of tasks) {
      for (const [type, init] of task) events.dispatchEvent(new (type.startsWith("key") ? kinds.KeyboardEvent : kinds.UIEvent)(type, init));
      await new Promise((r) => setTimeout(r, 3));
    }
    return port.sent.filter((m) => m.t === "press").length - was;
  };
  return { port, kinds, presses };
}
const DOWN = ["pointerdown"];
const UP = ["pointerup"];
const CLICK = ["click", { detail: 1 }];
/** What the browser makes of a key, a label's click or a screen reader's. */
const MADE = ["click", { detail: 0 }];
const key = (type, k, more = {}) => [type, { key: k, ...more }];

test("the frame says each press the browser made, once, and none a script makes, a held key repeats or Pick takes", async () => {
  const { port, presses } = framed();
  assert.equal(await presses([DOWN], [UP, CLICK]), 1, "a tap, or a press held as long as one likes");
  assert.equal(await presses([DOWN], [UP], [CLICK]), 1, "a finger's click, a task after it lifts");
  assert.equal(await presses([DOWN], [UP, CLICK, MADE]), 1, "a label's, with the click it makes on its field");
  assert.equal(await presses([DOWN], [UP, CLICK], [DOWN], [UP, CLICK]), 2, "a double click is two");
  assert.equal(await presses([key("keydown", "Enter")], [key("keypress", "Enter"), MADE], [key("keyup", "Enter")]), 1, "Enter on a button");
  assert.equal(await presses([key("keydown", " ")], [key("keyup", " "), MADE]), 1, "Space on one");
  const again = [[key("keydown", "Enter", { repeat: true })], [key("keypress", "Enter", { repeat: true }), MADE]];
  assert.equal(await presses([key("keydown", "Enter")], [key("keypress", "Enter"), MADE], ...again, ...again, ...again, [key("keyup", "Enter")]), 1, "Enter held down on one");
  const chromium = (repeat) => [[key("keydown", "e", { repeat })], [MADE]];
  assert.equal(await presses([key("keydown", "Alt")], ...chromium(false), [key("keyup", "e")], [key("keyup", "Alt")]), 1, "an access key, its click a task after it");
  assert.equal(await presses([key("keydown", "Alt")], ...chromium(false), ...Array(6).fill(chromium(true)).flat(), [key("keyup", "e")], [key("keyup", "Alt")]), 1, "and held down");
  assert.equal(await presses([key("keydown", "Alt")], [key("keydown", "Escape")], [MADE], [key("keyup", "Escape")], [key("keyup", "Alt")]), 0, "one that presses nothing makes no click a press");
  const webkit = (repeat) => [MADE, key("keydown", "e", { repeat })];
  assert.equal(await presses([key("keydown", "Alt")], webkit(false), [key("keyup", "e")], [key("keyup", "Alt")]), 1, "WebKit's, its click just before it");
  assert.equal(await presses([key("keydown", "Alt")], webkit(false), ...Array(6).fill(webkit(true)), [key("keyup", "e")], [key("keyup", "Alt")]), 1, "and held down");
  const firefox = ["click", { detail: 0, source: 6 }];
  assert.equal(await presses([key("keydown", "Alt")], [key("keydown", "Shift")], [key("keydown", "e"), firefox], ...Array(6).fill([key("keydown", "e", { repeat: true }), firefox]), [key("keyup", "e")]), 1, "Firefox's, held down");
  assert.equal(await presses(...Array(7).fill([firefox])), 0, "and with the focus on Pill, whose keys are not heard here");
  assert.equal(await presses([key("keydown", "Control")], [key("keydown", "Alt")], [MADE], [MADE], [key("keyup", "Alt")], [key("keyup", "Control")]), 2, "a screen reader's clicks, its own chord held");
  assert.equal(await presses([key("keydown", "Enter")], [key("keypress", "Enter"), MADE], [MADE]), 2, "one after a key let go where the app heard it");
  assert.equal(await presses([MADE]), 1, "a screen reader's click, with no pointer or key behind it");
  assert.equal(await presses([MADE, MADE]), 1, "and with the one it makes on a label's field");
  for (const k of ["Escape", "Meta", "Control", "Alt", "Shift", "CapsLock"]) assert.equal(await presses([key("keydown", k)], [key("keyup", k)]), 0, `${k} presses nothing`);
  assert.equal(await presses([["pointerdown", { isTrusted: false }], ["keydown", { isTrusted: false }], ["click", { isTrusted: false }]]), 0, "a script's own");
  port.onmessage({ data: { t: "pick", on: true } });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await presses([DOWN], [UP]), 0, "Edit with agent's pick");
});

test("a View that redefines what an event says of itself makes no press more of one", async () => {
  const { kinds, presses } = framed();
  const says = (C, k, value) => Object.defineProperty(C.prototype, k, { configurable: true, get: () => value });
  says(kinds.UIEvent, "detail", 0);
  says(kinds.KeyboardEvent, "repeat", false);
  says(kinds.KeyboardEvent, "key", "a");
  // `type` too, in a real browser: view-links-browser.test.mjs (the stand-in is dispatched by its own).
  assert.equal(await presses([DOWN], [UP, CLICK]), 1);
  assert.equal(await presses([key("keydown", "ArrowDown")], ...Array(5).fill([key("keydown", "ArrowDown", { repeat: true })]), [key("keyup", "ArrowDown")]), 1);
  assert.equal(await presses([key("keydown", "Escape")], [key("keydown", "Shift")]), 0);
  assert.doesNotMatch(readFileSync(resolve(SRC, "sidebar-pages/frame.ts"), "utf8").split("// The member's own press")[1].split("// Pick:")[0].replace(/^\s*(\/\/|\/?\*).*$/gm, ""), /\be\.(?!isTrusted)|\bnow\(\)/, "nothing read of an event but isTrusted, and no clock");
});

test("where the browser has not what tells presses apart, those it would tell apart are none", async () => {
  assert.deepEqual(await (async () => {
    const { presses } = framed(["KeyboardEvent", "UIEvent"]);
    return [await presses([DOWN], [UP, CLICK]), await presses([key("keydown", "Enter")]), await presses([MADE])];
  })(), [1, 0, 0]);
});

// ------------------------------------------------------------------------------------------------ the host

test("the host: only where the hub says so, and only while the browser says a press is under way", async () => {
  const H = await load("views/viewHost", {
    "../sync": "const read = () => {}; const send = () => {}; const the = () => ({ onViewContractChanged: () => () => {} });",
    "../kit/Toast": "const toast = () => {};",
  });
  const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const say = (value) => Object.defineProperty(globalThis, "navigator", { configurable: true, value });
  const opened = [];
  const inPill = [];
  const parts = { view: () => ({ id: "spg_1", version: 1 }), route: { get: () => ({}), set() {}, subscribe: () => () => {} }, menu: async () => null, confirm: async () => false, select: async () => null, open: (t) => inPill.push(t) };
  let offered = false;
  const host = H.makeHost({ ...parts, link: { offered: () => offered, open: async (url, pressed) => (await pressed(), opened.push(url), true) } });
  const url = { kind: "url", id: PR };
  try {
    say({ userActivation: { isActive: true } });
    assert.throws(() => host.open(url), { code: "unsupported", message: H.LINKS_UNSUPPORTED }, "a hub that does not offer it");
    assert.throws(() => H.makeHost(parts).open(url), { code: "unsupported" }, "a host with no way out");
    offered = true;
    assert.equal(await host.open(url), true);
    say({ userActivation: { isActive: false } });
    await assert.rejects(host.open(url), /only from a tap or a key press/);
    say({});
    await assert.rejects(host.open(url), /only from a tap or a key press/, "a browser that does not say is no press, though a copy takes it for one");
    assert.equal(H.userActive(), true);
    // Chromium's word of a press in the frame may come after the frame's own.
    const late = { isActive: false };
    say({ userActivation: late });
    const waits = host.open(url);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(opened.length, 1, "nothing before the browser says so");
    late.isActive = true;
    assert.equal(await waits, true);
    host.open({ kind: "thread", id: "thr_1" });
    assert.deepEqual([opened, inPill], [[PR, PR], [{ kind: "thread", id: "thr_1" }]]);
  } finally {
    if (was) Object.defineProperty(globalThis, "navigator", was);
    else delete globalThis.navigator;
  }
});

// ------------------------------------------------------------------------------------------------ what is always allowed

const memory = (init = {}) => {
  const kept = new Map(Object.entries(init));
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
};
const FROM = { member: "mem_1", page: "spg_1", version: 1, since: 1 };

/** The way out over a View whose state `at` is, answering each ask with `say` (a choice, null for Cancel). */
function links(at, say, store = memory()) {
  const asked = [];
  const opened = [];
  const seen = { at, say, unasked: true, own: [], pressed: async () => {} };
  const go = L.makeLinks({
    from: () => seen.at,
    ask: async (a, go) => {
      asked.push(a);
      await seen.before?.();
      return seen.say ? go(seen.say) : false;
    },
    open: (url) => (opened.push(url), true),
    opensUnasked: () => seen.unasked,
    own: () => seen.own,
    store,
  });
  const open = (url) => go(url, () => seen.pressed());
  return { open, asked, opened, seen, store };
}

test("Open is for once; Always from this view is never asked again, for that host alone", async () => {
  const l = links(FROM, "once");
  assert.equal(await l.open(PR), true);
  assert.equal(await l.open(PR), true);
  assert.deepEqual(l.asked, [{ host: "github.com", url: PR, keep: true }, { host: "github.com", url: PR, keep: true }]);
  assert.equal(l.store.kept.size, 0, "nothing kept");
  l.seen.say = "always";
  assert.equal(await l.open(PR), true);
  l.seen.say = null;
  assert.equal(await l.open("https://github.com/another"), true, "allowed: not asked");
  assert.equal(l.asked.length, 3);
  for (const other of ["https://gist.github.com/", "https://github.com:8443/", "https://github.com.evil.example/", "https://github.com./"]) {
    assert.equal(await l.open(other), false, other);
    assert.equal(l.asked.at(-1).host, new URL(other).host, "asked about by its own host");
  }
  assert.deepEqual(l.opened, [PR, PR, PR, "https://github.com/another"], "Cancel opens nothing");
});

test("nothing is asked or opened before the press is known, nor for a View that moved on by then", async () => {
  const l = links(FROM, "always");
  assert.equal(await l.open(PR), true);
  l.seen.pressed = async () => { throw new Error("no press"); };
  await assert.rejects(l.open(PR), /no press/, "allowed or not");
  await assert.rejects(l.open("https://example.com/"), /no press/);
  // Another author's version, itself allowed the site, comes as the last one's press is waited for.
  const theirs = { ...FROM, version: 2, since: 2 };
  L.allow(l.store, theirs, "github.com");
  l.seen.pressed = async () => void (l.seen.at = theirs);
  assert.equal(await l.open(PR), false);
  assert.deepEqual([l.asked.length, l.opened], [1, [PR]]);
});

test("what is allowed is the member's own, for one View, and goes as someone else publishes it", async () => {
  const store = memory();
  await links(FROM, "always", store).open(PR);
  const asks = async (at) => {
    const l = links(at, null, store);
    await l.open(PR);
    return l.asked.map((a) => a.keep);
  };
  assert.deepEqual(await asks(FROM), []);
  assert.deepEqual(await asks({ ...FROM, version: 7 }), [], "the same author's later version");
  assert.deepEqual(await asks({ ...FROM, member: "mem_2" }), [true], "another member");
  assert.deepEqual(await asks({ ...FROM, page: "spg_2" }), [true], "another View");
  assert.deepEqual(await asks({ ...FROM, version: 8, since: 8 }), [true], "another author's version");
  assert.deepEqual(await asks({ ...FROM, version: 9, since: 9 }), [true], "the first author again: a run of its own");
  // One from before the author's run, still in the frame or shown for one that failed, may be another's work.
  assert.deepEqual(await asks({ ...FROM, version: 7, since: 8 }), [false]);
  assert.deepEqual(await asks({ ...FROM, since: null }), [false], "nobody known to publish it, or a preview");
  assert.deepEqual(await asks({ ...FROM, member: null }), [false]);
  // Allowed again under the new author, what was kept under the one before is gone for good.
  await links({ ...FROM, version: 8, since: 8 }, "always", store).open("https://example.com/");
  assert.deepEqual(JSON.parse(store.kept.get(L.allowedKey("mem_1"))), [{ page: "spg_1", since: 8, hosts: ["example.com"] }]);
  assert.deepEqual(await asks(FROM), [true]);
});

test("nothing opens for a View that left, moved on or was published again while the member was asked", async () => {
  for (const [how, then] of [["left, or locked", null], ["another version", { ...FROM, version: 2 }], ["another author", { ...FROM, version: 2, since: 2 }], ["another member", { ...FROM, member: "mem_2" }]]) {
    const l = links(FROM, "always");
    l.seen.before = () => void (l.seen.at = then);
    assert.equal(await l.open(PR), false, how);
    assert.deepEqual([l.opened, l.store.kept.size], [[], 0], how);
  }
  const gone = links(null, "always");
  assert.equal(await gone.open(PR), false);
  assert.deepEqual(gone.asked, [], "gone already: not even asked");
});

test("what is kept is held to its shape and its most, and a store that fails asks again", async () => {
  for (const junk of ["{", "null", "5", '{"page":"spg_1"}', '[null,{"page":"spg_1"},{"page":"spg_1","since":"1","hosts":["github.com"]},{"page":"spg_1","since":1,"hosts":"github.com"}]', '[{"page":"spg_1","since":0,"hosts":["github.com"]}]', '[{"page":"spg_1","since":-1,"hosts":["github.com"]}]'])
    for (const since of [1, 0, -1]) assert.equal(L.allows(memory({ [L.allowedKey("mem_1")]: junk }), { ...FROM, since }, "github.com"), false, junk);
  const store = memory();
  for (let i = 0; i < L.HOSTS_KEPT + 5; i++) L.allow(store, FROM, `h${i}.example`);
  assert.deepEqual([L.allows(store, FROM, "h4.example"), L.allows(store, FROM, "h5.example")], [false, true]);
  for (let i = 0; i < L.VIEWS_KEPT; i++) L.allow(store, { ...FROM, page: `spg_n${i}` }, "a.example");
  assert.equal(L.allows(store, FROM, "h5.example"), false, "the oldest View goes first");
  const full = { getItem: () => { throw new Error("refused"); }, setItem: () => { throw new Error("full"); } };
  const l = links(FROM, "always", full);
  assert.equal(await l.open(PR), true, "opened all the same");
  assert.equal(await links(FROM, null, null).open(PR), false, "no store at all: asked");
});

test("Pill's own pages are never opened by an address, whichever of its apps asks", async () => {
  const hub = { url: "wss://hub.tail1234.ts.net/feed", routes: [{ url: "wss://hub.tail1234.ts.net/feed" }, { url: "ws://192.168.1.20:7420/" }, { url: "wss://pill.example.com:8443/", on: false }, { url: "wss://relay.example/line", relay: { relayUrl: "https://relay.example" } }] };
  const line = { routes: [{ url: "wss://learnt.example/" }] };
  const PILLS = [
    "https://pill.link/pair/hub_1#k=a&t=b", "https://www.pill.link/", "https://app.pill.link/#/pair/abc", "https://secrets.pill.link/hub_1#k=a&t=b", "https://secrets.pill.link:8443/", "https://PILL.link./pair/x", "https://app.pill.link./",
    "https://hub.tail1234.ts.net/#/pair/abc", "https://hub.tail1234.ts.net./#/pair/abc", "https://hub.tail1234.ts.net:443/", "https://192.168.1.20:7420/", "https://pill.example.com:8443/", "https://relay.example/pair/x", "https://learnt.example/",
  ];
  const OTHERS = [PR, "https://pill.link.example/", "https://notpill.link/", "https://tail1234.ts.net/", "https://grafana.hub.tail1234.ts.net/", "https://hub.tail1234.ts.net:3000/", "https://pill.example.com/"];
  for (const [app, here] of [["a browser on the hub", "https://hub.tail1234.ts.net/#/inbox"], ["the desktop app", "http://127.0.0.1:7420/"], ["the iOS app", "capacitor://localhost/"], ["the Android app", "https://localhost/"], ["app.pill.link", "https://app.pill.link/"]]) {
    const l = links(FROM, "always");
    l.seen.own = L.pillAddresses(here, hub, line, null);
    for (const url of PILLS) await assert.rejects(l.open(url), /by their kind and id/, `${app}: ${url}`);
    assert.deepEqual([l.asked, l.opened], [[], []], app);
    for (const url of OTHERS) assert.equal(await l.open(url), true, `${app}: ${url}`);
  }
  const l = links(FROM, "once");
  l.seen.own = L.pillAddresses("http://127.0.0.1:7420/", null, undefined);
  await assert.rejects(l.open("https://127.0.0.1:7420/"), /by their kind and id/, "the app's own page, with no hub known yet");
  assert.equal(await l.open("https://127.0.0.1:3000/"), true, "another of this computer's");
});

test("an address that names no site for good is asked about each time, and none is kept", async () => {
  for (const url of ["https://192.168.1.9/", "https://0x7f.1/", "https://[::1]/", "https://[fd00::2]:8443/a", "https://localhost/", "https://localhost./", "https://app.localhost:3000/"]) {
    const l = links(FROM, "always");
    assert.equal(await l.open(url), true, url);
    assert.equal(await l.open(url), true, url);
    assert.deepEqual([l.asked.map((a) => a.keep), l.store.kept.size], [[false, false], 0], url);
  }
  const l = links(FROM, "always");
  await l.open("https://1.example/");
  assert.equal(l.asked[0].keep, true, "a name that only starts with a number");
});

test("a browser that opens a window only in the press itself is never told to without one: the member is asked", async () => {
  // `window.open` there gives null and opens nothing. It is not called, and the View is never told that a page opened.
  const l = links(FROM, "always");
  await l.open(PR);
  assert.equal(l.store.kept.size, 1);
  l.seen.unasked = false;
  l.seen.say = null;
  assert.equal(await l.open(PR), false, "allowed once, and asked all the same");
  assert.deepEqual([l.asked.length, l.asked[1].keep, l.opened.length], [2, false, 1], "with nothing promised for the next time");
  l.seen.say = "once";
  assert.equal(await l.open(PR), true, "from the ask's own Open, a press on Pill");
  assert.equal(l.opened.length, 2);
  // Which browsers those are, by what each says it is.
  const { opensUnpressed } = await load("settings/oauthCapture");
  const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const on = (userAgent, isActive = true) => {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent, userActivation: { isActive } } });
    return opensUnpressed();
  };
  const KIT = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
  try {
    for (const ua of [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${KIT} Version/26.0 Safari/605.1.15`, `Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) ${KIT} Mobile/15E148`, `Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) ${KIT} CriOS/143.0 Mobile/15E148 Safari/604.1`]) assert.equal(on(ua), false, ua);
    const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    assert.deepEqual([on(chrome), on(chrome, false), on("Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0")], [true, false, true]);
  } finally {
    if (was) Object.defineProperty(globalThis, "navigator", was);
    else delete globalThis.navigator;
  }
});

test("what is allowed is listed for the View, taken back one by one, and forgotten as the device signs out", async () => {
  const store = memory({ "pill.theme": "dark", "pill.view_linksx": "kept" });
  for (const url of [PR, "https://example.com:8443/"]) await links(FROM, "always", store).open(url);
  await links({ ...FROM, page: "spg_2" }, "always", store).open(PR);
  await links({ ...FROM, member: "mem_2" }, "always", store).open(PR);
  assert.deepEqual(L.allowedHosts(FROM, store), ["github.com", "example.com:8443"]);
  assert.deepEqual([L.allowedHosts({ ...FROM, since: 4 }, store), L.allowedHosts({ ...FROM, since: null }, store), L.allowedHosts({ ...FROM, member: null }, store)], [[], [], []], "another author's run opens none of them, so none is listed");
  L.disallow(FROM, "github.com", store);
  assert.deepEqual([L.allowedHosts(FROM, store), L.allows(store, FROM, "github.com")], [["example.com:8443"], false]);
  assert.deepEqual([L.allowedHosts({ ...FROM, page: "spg_2" }, store), L.allowedHosts({ ...FROM, member: "mem_2" }, store)], [["github.com"], ["github.com"]], "another View's, and another member's, stay");
  L.disallow(FROM, "example.com:8443", store);
  assert.deepEqual(JSON.parse(store.kept.get(L.allowedKey("mem_1"))).map((a) => a.page), ["spg_2"], "a View with none left is gone");
  L.clearAllViewLinks(store);
  assert.deepEqual([...store.kept.keys()], ["pill.theme", "pill.view_linksx"]);
  L.clearAllViewLinks(null);
});

test("a View's row says where its author's run starts only where the hub says who and since when", () => {
  const since = (author) => viewOf({ id: "spg_1", slug: "a", version: 3, ...(author === undefined ? {} : { author }) })?.author_since;
  const by = { kind: "thread", thread: "thr_1" };
  assert.equal(since({ by, since: 2 }), 2);
  for (const none of [undefined, null, { by }, { since: 2 }, { by, since: 0 }, { by, since: "2" }, { by, since: 1.5 }]) assert.equal(since(none), null, JSON.stringify(none));
});

// ------------------------------------------------------------------------------------------------ the ask

const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const [O] = await loadMany(["views/HostOverlays"], {
  "solid-js": `import { For, Show, createSignal } from "${SOLID}";`,
  "../kit/Sheet": 'const Sheet = "Sheet", Confirm = "Confirm";',
  "../kit/Button": 'const Btn = "Btn";',
  "../ui": 'const Ic = "Ic";',
  "./contracts": "const effectWord = String, humanLabel = String, mutationFields = () => [], mutationSummary = () => ({});",
});

test("the ask: one at a time, never over a write or the App lock, and dismissed as the View goes or is replaced", async () => {
  let locked = false;
  const o = O.makeOverlays({ frame: () => null, locked: () => locked, rtl: () => false, settled: (f) => f(), open() {}, close() {}, watch() {} });
  const ask = { host: "github.com", url: PR, keep: true };
  const never = () => assert.fail("nothing was pressed");
  for (const [how, end] of [["a new version, or the lock coming up", () => o.closeAsks()], ["the View gone", () => o.close()], ["a hub that offers them no more", () => o.closeLink()], ["another of the View's asks", () => void o.confirm({ title: "Sure?" })]]) {
    const first = o.link(ask, never);
    solid.flush();
    assert.equal(await o.link({ ...ask, host: "evil.example" }, never), false, "a second never takes its place");
    end();
    solid.flush();
    assert.equal(await first, false, how);
    o.close();
    solid.flush();
  }
  locked = true;
  assert.equal(await o.link(ask, never), false, "behind the lock");
  locked = false;
  const write = o.mutation({ gate: "confirm" });
  solid.flush();
  assert.equal(await o.link(ask, never), false, "over a write's sheet");
  write.done();
  // By the source: the way out is Pill's own, with no opener and no referrer, and only for the View on screen.
  const src = (rel) => readFileSync(resolve(SRC, rel), "utf8");
  assert.match(src("views/ViewScreen.tsx"), /ask: overlays\.link,\n    open: openPage,/);
  // A confirm of the View's own is not a web page's ask: what takes that one down leaves it.
  const sure = o.confirm({ title: "Sure?" });
  solid.flush();
  o.closeLink();
  solid.flush();
  o.close();
  assert.equal(await sure, false);
  assert.match(src("views/ViewScreen.tsx"), /if \(gone \|\| !untrack\(linksOffered\) \|\| /, "and the answer itself asks the hub's word again");
  assert.match(src("settings/oauthCapture.ts"), /window\.open\(u\.href, "_blank", "noopener,noreferrer"\)/);
  assert.doesNotMatch(src("views/links.ts").replace(/^\s*(\/\/|\/?\*).*$/gm, ""), /window\.open|pill\.store|store_set/);
});
