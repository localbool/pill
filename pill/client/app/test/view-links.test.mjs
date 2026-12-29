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

test("the frame says each press the browser made, once, and none a script makes or Pick takes", async () => {
  const doc = new Doc();
  const script = doc.createElement("script");
  doc.documentElement.append(script);
  doc.currentScript = script;
  const posts = [];
  const events = new Target();
  const defined = new Map();
  let now = 1_000_000;
  const g = {
    document: doc, parent: { postMessage: (m, o, transfer) => posts.push({ m, transfer }) }, console: { error() {}, warn() {}, log() {} }, scrollY: 0, innerWidth: 390, innerHeight: 800,
    scrollTo() {}, requestAnimationFrame: () => 1, CSS: { escape: (s) => s }, Element: El, HTMLElement: class {}, customElements: { get: (n) => defined.get(n), define: (n, c) => defined.set(n, c) },
    MessageChannel: FakeChannel, MessagePort: FakePort, addEventListener: (t, f, o) => events.addEventListener(t, f, o), removeEventListener() {}, dispatchEvent: (e) => events.dispatchEvent(e),
    setTimeout, clearTimeout, DOMException, Event: FakeEvent, structuredClone,
  };
  const ctx = vm.createContext(g);
  vm.runInContext("window = globalThis;", ctx);
  ctx.__now = () => now;
  vm.runInContext("Date.now = () => __now();", ctx);
  vm.runInContext(frameScript({ token: "cd".repeat(16), kit: 3, mode: "dark", frame: "desk", pointer: "fine", scrollY: 0 }), ctx);
  const port = posts[0].transfer[0].other;
  const presses = () => port.sent.filter((m) => m.t === "press").length;
  const fire = (type, init = {}) => events.dispatchEvent(new FakeEvent(type, { isTrusted: true, target: null, ...init }));
  const count = (fn) => {
    const was = presses();
    fn();
    return presses() - was;
  };
  assert.equal(count(() => (fire("pointerdown"), fire("pointerup"), (now += 90), fire("click"))), 1, "a tap is one press");
  assert.equal(count(() => (fire("keydown", { key: "Enter" }), fire("click"))), 1, "Enter on a button");
  now += 5000;
  assert.equal(count(() => fire("click")), 1, "a screen reader's click, with no pointer or key before it");
  assert.equal(count(() => fire("keydown", { key: "Enter", repeat: true })), 0, "a key held down");
  assert.equal(count(() => ["pointerdown", "keydown", "click"].forEach((t) => fire(t, { isTrusted: false }))), 0, "a script's own");
  port.onmessage({ data: { t: "pick", on: true } });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(count(() => fire("pointerdown")), 0, "Edit with agent's pick");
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
  const host = H.makeHost({ ...parts, link: { offered: () => offered, open: async (url) => (opened.push(url), true) } });
  const url = { kind: "url", id: PR };
  try {
    say({ userActivation: { isActive: true } });
    assert.throws(() => host.open(url), { code: "unsupported", message: H.LINKS_UNSUPPORTED }, "a hub that does not offer it");
    assert.throws(() => H.makeHost(parts).open(url), { code: "unsupported" }, "a host with no way out");
    offered = true;
    assert.equal(await host.open(url), true);
    say({ userActivation: { isActive: false } });
    assert.throws(() => host.open(url), /only from a tap or a key press/);
    say({});
    assert.throws(() => host.open(url), /only from a tap or a key press/, "a browser that does not say is no press, though a copy takes it for one");
    assert.equal(H.userActive(), true);
    host.open({ kind: "thread", id: "thr_1" });
    assert.deepEqual([opened, inPill], [[PR], [{ kind: "thread", id: "thr_1" }]]);
  } finally {
    if (was) Object.defineProperty(globalThis, "navigator", was);
    else delete globalThis.navigator;
  }
});

// ------------------------------------------------------------------------------------------------ what is always allowed

const memory = (init = {}) => {
  const kept = new Map(Object.entries(init));
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
};
const FROM = { member: "mem_1", page: "spg_1", version: 1, since: 1 };

/** The way out over a View whose state `at` is, answering each ask with `say` (a choice, null for Cancel). */
function links(at, say, store = memory()) {
  const asked = [];
  const opened = [];
  const seen = { at, say };
  const open = L.makeLinks({
    from: () => seen.at,
    ask: async (a, go) => {
      asked.push(a);
      await seen.before?.();
      return seen.say ? go(seen.say) : false;
    },
    open: (url) => (opened.push(url), true),
    store,
  });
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
  for (const junk of ["{", "null", "5", '{"page":"spg_1"}', '[null,{"page":"spg_1"},{"page":"spg_1","since":"1","hosts":["github.com"]},{"page":"spg_1","since":1,"hosts":"github.com"}]'])
    assert.equal(L.allows(memory({ [L.allowedKey("mem_1")]: junk }), FROM, "github.com"), false, junk);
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

test("Pill's own pages are never opened by an address", async () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "https://pill.example" } });
  try {
    const l = links(FROM, "always");
    await assert.rejects(l.open("https://pill.example/#/pair/abc"), /by their kind and id/);
    assert.deepEqual([l.asked, l.opened], [[], []]);
    assert.equal(await l.open(PR), true);
  } finally {
    if (was) Object.defineProperty(globalThis, "location", was);
    else delete globalThis.location;
  }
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
  for (const [how, end] of [["a new version, or the lock coming up", () => o.closeAsks()], ["the View gone", () => o.close()], ["another of the View's asks", () => void o.confirm({ title: "Sure?" })]]) {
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
  assert.match(src("settings/oauthCapture.ts"), /window\.open\(u\.href, "_blank", "noopener,noreferrer"\)/);
  assert.doesNotMatch(src("views/links.ts").replace(/^\s*(\/\/|\/?\*).*$/gm, ""), /window\.open|pill\.store|store_set/);
});
