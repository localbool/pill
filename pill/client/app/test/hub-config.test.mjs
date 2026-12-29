// What a device keeps of its hub (`hubConfig.ts`, `pill.hub` version 2) and how this screen keeps it (`sync.ts`), with
// no page: a version 1 config (an earlier app's, a sign-in's, the desktop window's) upgraded in place with its fields
// as they were and its copy's name kept; a version 2 one checked; the ways kept in the person's order, on or off, one
// pinned, the paired way never taken away; the welcome's keys kept. Then `sync.ts` over a stand-in engine and a
// stand-in `localStorage`: the engine started with the ways, the pin and the keys (and a relay pairing still known as
// one); a change refused in plain words once another tab signed out or in again, nothing written; the same config
// written again by another tab redrawing nothing; and a changed hub key another tab trusted taken here too, whether
// this screen hears of it before or after its engine says the key changed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SYNC_ROUTES = (up) => `import { directRoute, isE2eKey, isHubKey, kindOfFeed, rankOf, relayRoute, wayOf } from "${up}sync/src/routes";`;
const hc = await load("hubConfig", { "@pill/sync": SYNC_ROUTES("../../") });

const KEY = "hpk_0123456789abcdef0123";
const OTHER = "hpk_ffffffffffffffffffff";
const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../../vendor/pill-link/web/test/vectors.json"), "utf8"));
const E2E = v.hub_key;

test("a version 1 config is upgraded in place: every field as it was, its url the copy's name, its way the only one", () => {
  const v1 = { url: "wss://mbp.tail1234.ts.net/", token: "pd_tok", device: "dev_1" };
  const c = hc.migrate(v1);
  assert.equal(c.v, 2);
  for (const [k, val] of Object.entries(v1)) assert.equal(c[k], val, `${k} kept where it was, for an earlier app`);
  assert.equal(c.cacheName, v1.url, "the device's copy keeps its name");
  assert.deepEqual(c.routes, [{ id: "tailscale:wss://mbp.tail1234.ts.net/", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/", on: true, paired: true, from: "hub" }]);
  assert.equal(c.pinned, null);
  assert.deepEqual(c.keys, {});
  assert.equal(hc.racesWays(c), false, "one way alone: the line dials it as it always did");
  // Read again, it is the same.
  assert.deepEqual(hc.migrate(JSON.parse(JSON.stringify(c))), c);
});

test("the desktop window's entry (script.rs) and a relay pairing upgrade too; the relay's key stays where it was", () => {
  const desk = hc.migrate({ url: "ws://127.0.0.1:7420/", token: "abc123" });
  assert.equal(desk.routes[0].kind, "local");
  assert.equal(desk.cacheName, "ws://127.0.0.1:7420/");
  const relay = hc.migrate({ url: `https://pill.link/pair/${v.hub_id}`, token: "pd_t", mode: "relay", relayUrl: "https://pill.link", hubId: v.hub_id, hubKey: E2E });
  assert.equal(relay.hubKey, E2E, "version 1's hubKey (the relay's Ed25519 key) is untouched");
  assert.equal(relay.mode, "relay");
  assert.equal(relay.routes.length, 1);
  assert.equal(relay.routes[0].kind, "relay");
  assert.deepEqual(relay.routes[0].relay, { relayUrl: "https://pill.link", hubKey: E2E, hubId: v.hub_id });
  assert.equal(relay.cacheName, `https://pill.link/pair/${v.hub_id}`);
  // Not a config: nothing.
  assert.equal(hc.migrate(null), null);
  assert.equal(hc.migrate({ url: "ws://x/" }), null);
  assert.equal(hc.migrate([1]), null);
});

test("a version 2 config is checked: ways that are not ways dropped, the paired way kept and on, a pin on a way off let go, keys only in their shapes", () => {
  const kept = {
    v: 2,
    url: "wss://hub.example.com/",
    token: "pd_t",
    cacheName: "wss://old.example.com/",
    routes: [
      { id: "lan:ws://192.168.1.20:7420/", kind: "lan", url: "ws://192.168.1.20:7420/", on: false, from: "hub", paired: true },
      { id: "custom:wss://hub.example.com/", kind: "custom", url: "wss://hub.example.com/", on: false, from: "manual" },
      { id: "x", kind: "warp", url: "ws://x/" },
      { id: "dup", kind: "lan", url: "ws://192.168.1.20:7420", on: true },
      { id: "relay:bad", kind: "relay", url: "https://pill.link/pair/hub", relay: { relayUrl: "https://pill.link", hubKey: "short" } },
    ],
    pinned: "lan:ws://192.168.1.20:7420/",
    keys: { hub: KEY, e2e: "nope" },
    future: { kept: true },
  };
  const c = hc.migrate(kept);
  assert.deepEqual(c.routes.map((r) => [r.kind, r.on, !!r.paired]), [["lan", false, false], ["custom", true, true]], "only the paired way is paired, and it is on");
  assert.equal(c.cacheName, "wss://old.example.com/", "the copy's name is never changed");
  assert.equal(c.pinned, null, "a pin on a way that is off is let go");
  assert.deepEqual(c.keys, { hub: KEY });
  assert.deepEqual(c.future, { kept: true }, "a later version's own fields are kept");
  assert.equal(hc.migrate({ ...kept, v: 3 }).v, 3, "a later version is not written down to 2");
  // The paired way missing from the kept ways: put back first.
  const lost = hc.migrate({ ...kept, routes: [kept.routes[0]] });
  assert.equal(lost.routes[0].paired, true);
  assert.equal(lost.routes[0].kind, "custom");
});

test("the ways go to the sync client in the person's order, those on; one moved, turned off, pinned, removed", () => {
  let c = hc.migrate({ url: "wss://mbp.tail1234.ts.net/", token: "pd_t" });
  const lan = { id: "lan:ws://192.168.1.20:7420/", kind: "lan", url: "ws://192.168.1.20:7420/", on: true, from: "hub" };
  const relay = hc.savedOf({ id: "relay:r", kind: "relay", url: "https://pill.link/pair/x", relay: { relayUrl: "https://pill.link", hubKey: E2E } }, "manual");
  c = hc.addRoute(c, lan);
  c = hc.addRoute(c, relay);
  assert.equal(hc.addRoute(c, { ...lan, id: "other-id", url: "ws://192.168.1.20:7420" }).routes.length, 3, "the same way twice is kept once");
  assert.equal(hc.racesWays(c), true);
  assert.deepEqual(hc.routesFor(c).map((r) => [r.kind, r.rank]), [["lan", 0], ["tailscale", 1], ["relay", 2]], "each added where its tier puts it");
  assert.deepEqual(hc.routesFor(c)[2].relay, { relayUrl: "https://pill.link", hubKey: E2E });
  const tail = c.routes.find((r) => r.kind === "tailscale").id;
  c = hc.moveRoute(c, tail, -1);
  assert.deepEqual(hc.routesFor(c).map((r) => r.kind), ["tailscale", "lan", "relay"], "moved above the local network");
  assert.equal(hc.moveRoute(c, tail, -1), c, "the first goes no higher");
  assert.equal(hc.moveRoute(c, relay.id, 1), c, "the last no lower");
  c = hc.pinRoute(c, relay.id);
  assert.equal(c.pinned, relay.id);
  c = hc.setRouteOn(c, relay.id, false);
  assert.equal(c.pinned, null, "turned off: its pin let go");
  assert.deepEqual(hc.routesFor(c).map((r) => [r.kind, r.rank]), [["tailscale", 0], ["lan", 1]]);
  assert.equal(hc.pinRoute(c, relay.id), c, "a way that is off is not pinned");
  const paired = c.routes.find((r) => r.paired).id;
  assert.equal(hc.setRouteOn(c, paired, false), c, "the paired way is never off");
  assert.equal(hc.removeRoute(c, paired), c, "nor taken away");
  c = hc.pinRoute(c, lan.id);
  c = hc.removeRoute(c, lan.id);
  assert.equal(c.pinned, null, "taken away: its pin let go");
  c = hc.removeRoute(c, relay.id);
  assert.deepEqual(c.routes.map((r) => r.kind), ["tailscale"]);
  assert.equal(hc.removeRoute(c, paired), c, "the last way stays");
  assert.equal(hc.racesWays(c), false);
});

test("how a slow line is spared is kept as `on` or `off` alone; anything else is as if never set", () => {
  const base = { url: "wss://hub.example.com/", token: "pd_t" };
  for (const v of ["on", "off"]) assert.equal(hc.migrate({ ...base, lowBandwidth: v }).lowBandwidth, v);
  for (const v of [undefined, "auto", "ON", true, null, 1]) assert.equal("lowBandwidth" in hc.migrate({ ...base, lowBandwidth: v }), false, String(v));
});

test("racesWays: a plain way to another machine goes through /e2e once the hub's key is kept and the page can do the handshake", () => {
  const tailnet = hc.migrate({ url: "ws://100.64.0.10:7420/", token: "pd_t" });
  const keyed = { ...tailnet, keys: { e2e: E2E } };
  assert.equal(hc.racesWays(tailnet, true), false, "first dial, no key yet: plain, to learn it (trust on first use)");
  assert.equal(hc.racesWays(tailnet, false), false);
  assert.equal(hc.racesWays(keyed, true), true, "key kept, WebCrypto here: every later dial goes /e2e");
  assert.equal(hc.racesWays(keyed, false), false, "no WebCrypto (a plain-http browser tab): the plain line, as before");
  assert.equal(hc.racesWays({ ...tailnet, keys: { hub: KEY } }, true), false, "the hpk_ key alone proves nothing end to end");
  // Ways that never need the handshake: TLS, this machine, a relay. Keyed or not, one way alone stays a plain dial.
  for (const url of ["wss://mbp.tail1234.ts.net/", "wss://hub.example.com/", "ws://127.0.0.1:7420/", "ws://localhost:7420/"]) {
    const c = { ...hc.migrate({ url, token: "pd_t" }), keys: { e2e: E2E } };
    assert.equal(hc.racesWays(c, true), false, url);
    assert.equal(hc.racesWays(c, false), false, url);
  }
  const relay = { ...hc.migrate({ url: `https://pill.link/pair/${v.hub_id}`, token: "pd_t", mode: "relay", relayUrl: "https://pill.link", hubId: v.hub_id, hubKey: E2E }), keys: { e2e: E2E } };
  assert.equal(hc.racesWays(relay, true), false, "a relay's way: its own handshake");
  // A plain way that is off is not dialled, so it asks nothing.
  const lanOff = hc.setRouteOn(hc.addRoute({ ...hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" }), keys: { e2e: E2E } }, { id: "lan:ws://192.168.1.20:7420/", kind: "lan", url: "ws://192.168.1.20:7420/", on: true, from: "hub" }), "lan:ws://192.168.1.20:7420/", false);
  assert.equal(hc.racesWays(lanOff, true), false);
  // More than one way on, or a pin: raced, whatever the page can do.
  assert.equal(hc.racesWays(hc.addRoute(tailnet, { id: "tailscale:wss://mbp.tail1234.ts.net/", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/", on: true, from: "hub" }), false), true);
});

test("the welcome's keys are kept beside the token, only in their shapes; the way in use said in words", () => {
  const c = hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" });
  const learned = hc.learnKeys(c, { hubKey: KEY, e2eKey: E2E });
  assert.deepEqual(learned.keys, { hub: KEY, e2e: E2E });
  assert.equal(hc.learnKeys(learned, { hubKey: KEY, e2eKey: E2E }), learned, "nothing new: the same config");
  assert.equal(hc.learnKeys(learned, { hubKey: "junk", e2eKey: null }), learned, "a key not in its shape is not taken");
  assert.equal(hc.learnKeys(learned, { hubKey: OTHER }), learned, "a welcome alone never replaces a key kept (another tab's, kept first)");
  assert.deepEqual(hc.learnKeys(hc.migrate({ url: "wss://hub.example.com/", token: "pd_t", v: 2, keys: { hub: KEY } }), { hubKey: OTHER, e2eKey: E2E }).keys, { hub: KEY, e2e: E2E }, "it only fills the key not kept yet");
  assert.deepEqual(hc.learnKeys(learned, { hubKey: OTHER }, true).keys, { hub: OTHER, e2e: E2E }, "a key the person trusted replaces the old");
  assert.equal(hc.viaWords({ line: "open", activeRouteKind: "lan" }, c), "Local network");
  assert.equal(hc.viaWords({ line: "open" }, c), "Your address", "one way alone: the paired way's");
  assert.equal(hc.viaWords({ line: "dialling", activeRouteKind: "lan" }, c), null);
});

test("kept ways are read once each by id as well as by where they go", () => {
  const c = hc.migrate({
    v: 2,
    url: "wss://hub.example.com/",
    token: "pd_t",
    routes: [
      { id: "same", kind: "lan", url: "ws://192.168.1.20:7420/", on: true },
      { id: "same", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/", on: true },
    ],
  });
  assert.deepEqual(c.routes.map((r) => r.id).filter((id) => id === "same").length, 1, "one row per id, so Remove takes one");
  assert.equal(new Set(c.routes.map((r) => r.id)).size, c.routes.length);
});

// ---- sync.ts: how this screen keeps its hub ---------------------------------------------------------------------

const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const syncSource = readFileSync(resolve(here, "../src/sync.ts"), "utf8");
const { flush } = await import(solidUrl);
const solidImport = syncSource.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");

/** A `localStorage` of its own: what was set, and how many times. */
function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    sets: 0,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, val) {
      this.sets++;
      m.set(k, String(val));
    },
    removeItem: (k) => void m.delete(k),
    /** Another tab's write: no event here, as a browser fires none in the tab that wrote. */
    put: (k, val) => m.set(k, val),
  };
}

/** A stand-in engine: what it was started with, and every call made to it. */
function engine() {
  const e = { opts: null, calls: [], fns: [], status: { line: "open" } };
  e.say = (s) => {
    e.status = { ...e.status, ...s };
    for (const fn of e.fns) fn(e.status);
  };
  e.pill = {
    get status() {
      return e.status;
    },
    onStatus: (fn) => void e.fns.push(fn),
    // Each line that opens again (`sync.ts` bumps its link from it); nothing here opens one.
    onLineOpen: () => {},
    watchOtherItemCounts: () => {},
    // Each catch-up of the copy (`sync.ts` counts them for its `caughtUps`); nothing here catches up.
    onCaughtUp: () => {},
    // A ready edge of the line (`sync.ts`'s `watchReady` waits on it from the start); nothing here ever gets ready.
    until: () => new Promise(() => {}),
    setRoutes: (r) => e.calls.push(["setRoutes", r]),
    selectRoute: (id) => e.calls.push(["selectRoute", id]),
    trustHubKey: () => e.calls.push(["trustHubKey"]),
    probeRoutes: async () => ({}),
  };
  return e;
}

/** `sync.ts` afresh (its own module state), over a stand-in engine, `localStorage` and window. */
async function syncOver(store) {
  const e = engine();
  const listeners = [];
  globalThis.Worker = class {};
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true, writable: true });
  globalThis.addEventListener = (type, fn) => type === "storage" && listeners.push(fn);
  globalThis.__pillFake = { start: async (opts) => ((e.opts = opts), e.pill) };
  const sync = await load("sync", {
    "@pill/sync": `${SYNC_ROUTES("../../")}\nconst Pill = globalThis.__pillFake;`,
    "solid-js": `import {${solidImport[1]}} from "${solidUrl}";`,
  });
  /** Another tab wrote `pill.hub`: the event this tab is sent. */
  const otherTab = (c) => {
    const raw = c === null ? null : JSON.stringify(c);
    if (raw === null) store.removeItem("pill.hub");
    else store.put("pill.hub", raw);
    for (const fn of listeners) fn({ key: "pill.hub", storageArea: store, newValue: raw });
    // Solid holds a write until it flushes (as the page does between events): read after it.
    flush();
  };
  return { sync, e, otherTab };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const twoWays = () => {
  let c = hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" });
  c = hc.addRoute(c, { id: "tailscale:wss://mbp.tail1234.ts.net/", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/", on: true, from: "hub" });
  return c;
};

test("the engine starts with the ways in order, the pin, the keys and the copy's name; a relay pairing is still known as one", async () => {
  const c = { ...hc.pinRoute(twoWays(), "tailscale:wss://mbp.tail1234.ts.net/"), cacheName: "wss://first.example.com/", keys: { hub: KEY, e2e: E2E } };
  const store = storage({ "pill.hub": JSON.stringify(c) });
  const { sync, e } = await syncOver(store);
  await sync.start(c, "prj_a");
  assert.equal(e.opts.name, "wss://first.example.com/", "the copy keeps its name whichever way is in use");
  assert.equal(e.opts.project, "prj_a");
  assert.deepEqual(e.opts.routes.map((r) => [r.kind, r.rank]), [["tailscale", 0], ["custom", 1]]);
  assert.equal(e.opts.hubKey, KEY);
  assert.equal(e.opts.e2eKey, E2E);
  assert.equal(e.opts.workingSet, true, "a bounded working set, whichever ways the line has (Wave S3b)");
  assert.deepEqual(e.calls, [["selectRoute", "tailscale:wss://mbp.tail1234.ts.net/"]]);
  assert.equal(sync.pairedRelay(), false);
  assert.equal(sync.hubConfig(), c);
  assert.equal(store.sets, 0, "a version 2 config is never written back at the start");

  // One way alone: nothing raced, as it always did.
  const one = await syncOver(storage());
  await one.sync.start(hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" }), null);
  assert.equal(one.e.opts.routes, undefined);

  // Through a relay, by the config or by the older form: what goes up may cross it, with one way alone.
  const relayed = await syncOver(storage());
  await relayed.sync.start(hc.migrate({ url: `https://pill.link/pair/${v.hub_id}`, token: "pd_t", mode: "relay", relayUrl: "https://pill.link", hubId: v.hub_id, hubKey: E2E }), null);
  assert.equal(relayed.sync.pairedRelay(), true);
  assert.deepEqual(relayed.e.opts.relay, { relayUrl: "https://pill.link", hubKey: E2E });
  assert.equal(relayed.sync.mayCrossRelay(), true);
  // What this device set of a slow line is told to the engine: as it starts, unless `auto`, and as it is set.
  assert.deepEqual(relayed.e.calls, []);
  // It is kept with the ways, so another tab takes it too; a change to anything else tells the engine nothing of it.
  const on = { ...twoWays(), lowBandwidth: "on" };
  const store2 = storage({ "pill.hub": JSON.stringify(on) });
  const spared = await syncOver(store2);
  spared.e.pill.setLowBandwidth = (m) => spared.e.calls.push(["setLowBandwidth", m]);
  await spared.sync.start(on, null);
  assert.equal(spared.e.opts.lowBandwidth, "on", "the engine starts on it");
  assert.deepEqual([spared.sync.lowBandwidthMode(), spared.sync.isSlowRelay()], ["on", true]);
  const set = (mode) => {
    const out = spared.sync.setLowBandwidthMode(mode);
    flush();
    return ["c" in out, JSON.parse(store2.getItem("pill.hub")).lowBandwidth, spared.sync.lowBandwidthMode(), spared.sync.isSlowRelay()];
  };
  assert.deepEqual(set("off"), [true, "off", "off", false]);
  assert.deepEqual(set("off"), [true, "off", "off", false]);
  assert.deepEqual(set("auto"), [true, undefined, "auto", false]);
  spared.otherTab({ ...twoWays(), lowBandwidth: "on" });
  assert.equal(spared.sync.isSlowRelay(), true, "set in another tab");
  assert.deepEqual(spared.e.calls.map((c) => c[1]), ["off", "auto", "on"], "told each change, and none twice");
  assert.ok(spared.e.calls.every((c) => c[0] === "setLowBandwidth"));
  spared.otherTab(null);
  assert.ok("why" in spared.sync.setLowBandwidthMode("off"), "signed out in another tab: refused");
  const older = await syncOver(storage());
  await older.sync.start("wss://hub.test/", "token", null, { relayUrl: "https://pill.link", hubKey: E2E });
  assert.equal(older.sync.pairedRelay(), true);
  assert.equal(older.e.opts.name, "wss://hub.test/");
  const plain = await syncOver(storage());
  await plain.sync.start("wss://hub.test/", "token", null);
  assert.equal(plain.sync.pairedRelay(), false);
  assert.equal(plain.e.opts.relay, undefined);
});

test("low-bandwidth mode kept on this device holds only on a hub that offers the choice: elsewhere the line stays on auto", async () => {
  const on = { ...twoWays(), lowBandwidth: "on" };
  const store = storage({ "pill.hub": JSON.stringify(on) });
  const { sync, e } = await syncOver(store);
  e.pill.setLowBandwidth = (m) => e.calls.push(["setLowBandwidth", m]);
  await sync.start(on, null);
  const told = () => e.calls.filter(([c]) => c === "setLowBandwidth").map(([, m]) => m);
  const welcome = (features) => {
    e.say({ slowLink: true, ...(features ? { features } : {}) });
    flush();
    return [sync.lowBandwidthMode(), sync.isSlowRelay()];
  };
  assert.deepEqual(welcome(null), ["on", true], "as it was set, until the hub has said what it offers");
  assert.deepEqual(told(), []);
  // A hub that does not offer it: nothing on screen could undo it.
  e.say({ slowLink: false, features: ["binary_bytes"] });
  flush();
  assert.deepEqual([sync.lowBandwidthMode(), sync.isSlowRelay()], ["auto", false]);
  assert.deepEqual(told(), ["auto"]);
  assert.equal(JSON.parse(store.getItem("pill.hub")).lowBandwidth, "on", "kept all the same");
  welcome(["binary_bytes"]);
  sync.setLowBandwidthMode("off");
  sync.setLowBandwidthMode("on");
  flush();
  assert.deepEqual(told(), ["auto"], "nor told of a change to it there");
  // The hub updated to one that does.
  assert.deepEqual(welcome(["binary_bytes", "feat:low_bandwidth_mode"]), ["on", true]);
  assert.deepEqual(told(), ["auto", "on"]);
});

test("a change is written to what is kept now and handed to the engine; refused in plain words once another tab signed out or in again", async () => {
  const c = hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" });
  const store = storage({ "pill.hub": JSON.stringify(c) });
  const { sync, e, otherTab } = await syncOver(store);
  await sync.start(c, null);
  const tail = { id: "tailscale:wss://mbp.tail1234.ts.net/", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/", on: true, from: "hub" };
  const added = sync.editHub((h) => hc.addRoute(h, tail));
  flush();
  assert.ok("c" in added);
  assert.equal(JSON.parse(store.getItem("pill.hub")).routes.length, 2, "written");
  assert.deepEqual(e.calls.at(-1)[0], "setRoutes", "the engine is given the ways once more than one is on");
  // Nothing new: nothing written.
  const sets = store.sets;
  sync.editHub((h) => hc.addRoute(h, tail));
  assert.equal(store.sets, sets);

  // Another tab signed out: refused, said, nothing written.
  otherTab(null);
  const out = sync.editHub((h) => hc.removeRoute(h, tail.id));
  assert.match(out.why, /signed out in another tab/);
  assert.equal(store.getItem("pill.hub"), null, "nothing written back");
  assert.equal(sync.changeHub((h) => hc.removeRoute(h, tail.id)), null);
  // Another tab signed in again, as another device: refused, said, its config left as it is.
  const theirs = JSON.stringify(hc.migrate({ url: "wss://hub.example.com/", token: "pd_other" }));
  store.put("pill.hub", theirs);
  const again = sync.editHub((h) => hc.removeRoute(h, tail.id));
  assert.match(again.why, /Another tab signed in again/);
  assert.equal(store.getItem("pill.hub"), theirs);
});

test("the welcome's keys are kept once each; the same config written again by another tab redraws nothing and sends the engine nothing", async () => {
  const c = twoWays();
  const store = storage({ "pill.hub": JSON.stringify(c) });
  const { sync, e, otherTab } = await syncOver(store);
  await sync.start(c, null);
  e.say({ hubKey: KEY, e2eKey: E2E });
  flush();
  assert.deepEqual(JSON.parse(store.getItem("pill.hub")).keys, { hub: KEY, e2e: E2E });
  const sets = store.sets;
  e.say({ hubKey: KEY, e2eKey: E2E, rev: 2 });
  assert.equal(store.sets, sets, "said again: nothing written");

  const seen = sync.hubConfig();
  const calls = e.calls.length;
  // Another tab learned the very same keys and wrote the very same config.
  otherTab(JSON.parse(store.getItem("pill.hub")));
  assert.equal(sync.hubConfig(), seen, "the same config: not set again");
  assert.equal(e.calls.length, calls, "nothing handed to the engine");
  // Another tab moved a way: taken here, and handed to the engine.
  otherTab(hc.moveRoute(JSON.parse(store.getItem("pill.hub")), "tailscale:wss://mbp.tail1234.ts.net/", 1));
  assert.notEqual(sync.hubConfig(), seen);
  assert.equal(sync.hubConfig().routes[0].kind, "custom");
  assert.equal(e.calls.at(-1)[0], "setRoutes");
  // Another device's config (another tab signed in again) is not this screen's: not taken.
  const mine = sync.hubConfig();
  otherTab(hc.migrate({ url: "wss://hub.example.com/", token: "pd_other" }));
  assert.equal(sync.hubConfig(), mine);
});

test("paired by a plain tailnet link: the first welcome's Ed25519 key hands the engine its way, so every later dial goes /e2e", async () => {
  const c = hc.migrate({ url: "ws://100.64.0.10:7420/", token: "pd_t" });
  const store = storage({ "pill.hub": JSON.stringify(c) });
  const { sync, e } = await syncOver(store);
  await sync.start(c, null);
  assert.equal(e.opts.routes, undefined, "no key kept yet: the paired way dialled alone, plain, to learn it");
  e.say({ hubKey: KEY, e2eKey: E2E });
  flush();
  assert.deepEqual(JSON.parse(store.getItem("pill.hub")).keys, { hub: KEY, e2e: E2E });
  const handed = e.calls.filter(([name]) => name === "setRoutes");
  assert.equal(handed.length, 1, "the key kept: the engine is given the way once");
  assert.deepEqual(handed[0][1].map((r) => [r.kind, r.url, r.e2e]), [["tailscale", "ws://100.64.0.10:7420/", undefined]], "the paired way itself, never marked typed-in");
  assert.equal(e.calls.some(([name]) => name === "selectRoute"), false, "nothing pinned");
  e.say({ hubKey: KEY, e2eKey: E2E, rev: 2 });
  assert.equal(e.calls.filter(([name]) => name === "setRoutes").length, 1, "said again: nothing more");

  // Started again with the key kept: the ways are given from the first dial.
  const again = await syncOver(storage({ "pill.hub": JSON.stringify(sync.hubConfig()) }));
  await again.sync.start(sync.hubConfig(), null);
  assert.deepEqual(again.e.opts.routes.map((r) => r.url), ["ws://100.64.0.10:7420/"]);
  assert.equal(again.e.opts.e2eKey, E2E);

  // A plain-http browser tab has no WebCrypto: the plain line it always had, and nothing thrown.
  const was = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
  try {
    const tab = await syncOver(storage({ "pill.hub": JSON.stringify(sync.hubConfig()) }));
    await tab.sync.start(sync.hubConfig(), null);
    assert.equal(tab.e.opts.routes, undefined);
    assert.equal(tab.e.opts.e2eKey, E2E, "the key is still checked on the welcome");
  } finally {
    Object.defineProperty(globalThis, "crypto", was);
  }
});

test("a changed hub key another tab trusted is trusted here too, before or after this engine says it, once; another key never", async () => {
  const NEW = "hpk_1111111111aaaaaaaaaa";
  const c = hc.learnKeys(twoWays(), { hubKey: KEY, e2eKey: E2E });
  const changed = { key: "hub_key", pinned: KEY, said: NEW, routeId: null, primary: true };

  // Heard first: the engine waits on the key, then another tab trusts it.
  {
    const store = storage({ "pill.hub": JSON.stringify(c) });
    const { sync, e, otherTab } = await syncOver(store);
    await sync.start(c, null);
    e.say({ hubKeyChanged: changed });
    await tick();
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 0, "not trusted by this screen alone");
    assert.deepEqual(JSON.parse(store.getItem("pill.hub")).keys, { hub: KEY, e2e: E2E }, "nothing kept while it is undecided");
    otherTab(hc.learnKeys(c, { hubKey: NEW }, true));
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 1);
  }
  // Said late: another tab trusted it before this engine said the key changed.
  {
    const store = storage({ "pill.hub": JSON.stringify(c) });
    const { sync, e, otherTab } = await syncOver(store);
    await sync.start(c, null);
    otherTab(hc.learnKeys(c, { hubKey: NEW }, true));
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 0, "nothing to trust yet");
    e.say({ hubKeyChanged: changed });
    await tick();
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 1, "trusted at once: it is the key kept");
    e.say({ hubKeyChanged: changed, rev: 3 });
    await tick();
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 1, "once, never in a loop");
  }
  // Another key than the one kept: left for the person to decide.
  {
    const store = storage({ "pill.hub": JSON.stringify(c) });
    const { sync, e } = await syncOver(store);
    await sync.start(c, null);
    e.say({ hubKeyChanged: { ...changed, said: OTHER } });
    await tick();
    assert.equal(e.calls.filter(([w]) => w === "trustHubKey").length, 0);
    assert.equal(sync.keptKeySaid({ key: "hub_e2e_key", said: E2E }, { hub: KEY, e2e: E2E }), true);
    assert.equal(sync.keptKeySaid({ key: "hub_key", said: E2E }, { hub: KEY, e2e: E2E }), false, "a key is matched only as the kind it is");
    assert.equal(sync.keptKeySaid(null, { hub: KEY }), false);
  }
});

test("the person trusts the hub's new key here: the engine is told, the key it then says replaces the one kept, and a tab waiting on it trusts it too", async () => {
  const NEW = "hpk_2222222222bbbbbbbbbb";
  const NEW_E2E = `${"N".repeat(42)}A`;
  const c = hc.learnKeys(twoWays(), { hubKey: KEY, e2eKey: E2E });
  const changed = { key: "hub_key", pinned: KEY, said: NEW, routeId: "tailscale:wss://mbp.tail1234.ts.net/", primary: true };
  const trusts = (e) => e.calls.filter(([w]) => w === "trustHubKey").length;
  const store = storage({ "pill.hub": JSON.stringify(c) });

  // Two tabs over the one localStorage, both waiting on the paired way's changed key.
  const b = await syncOver(store);
  await b.sync.start(c, null);
  b.e.say({ hubKeyChanged: changed });
  const a = await syncOver(store);
  await a.sync.start(c, null);
  a.e.say({ hubKeyChanged: changed });
  await tick();
  assert.equal(trusts(a.e) + trusts(b.e), 0, "neither trusts on its own");

  // A welcome saying the new key while still undecided keeps nothing.
  a.e.say({ hubKeyChanged: changed, hubKey: NEW });
  flush();
  assert.deepEqual(JSON.parse(store.getItem("pill.hub")).keys, { hub: KEY, e2e: E2E }, "nothing kept while it is undecided");

  // The person chooses Trust in tab A (Settings → Devices → Connections): its engine is told, once.
  a.sync.trustHubKey();
  assert.equal(trusts(a.e), 1);
  // The engine pins the key, clears the change and dials again (MultiLine.trust → learned): the key it says replaces the kept one.
  a.e.say({ hubKeyChanged: null, hubKey: NEW, e2eKey: E2E });
  flush();
  const kept = JSON.parse(store.getItem("pill.hub"));
  assert.deepEqual(kept.keys, { hub: NEW, e2e: E2E }, "the trusted key kept, the other left as it was");
  assert.deepEqual(a.sync.hubConfig().keys, { hub: NEW, e2e: E2E });
  assert.equal(kept.token, c.token, "the same device");
  assert.deepEqual(kept.routes, c.routes, "the ways untouched");
  await tick();
  assert.equal(trusts(a.e), 1, "the key it now keeps is not trusted again in a loop");

  // Tab B hears the write: its engine waits on that very key, so it is trusted there too, once.
  b.otherTab(kept);
  assert.equal(trusts(b.e), 1);
  b.otherTab(kept);
  assert.equal(trusts(b.e), 1, "the same write heard again trusts nothing more");

  // Trusted once is not a standing yes: a later welcome with yet another key does not replace the one kept.
  a.e.say({ hubKey: OTHER });
  flush();
  assert.equal(JSON.parse(store.getItem("pill.hub")).keys.hub, NEW, "a welcome only fills a key not kept yet");

  // The end-to-end key likewise: undecided, then trusted, replaces only that key.
  const e2eChanged = { key: "hub_e2e_key", pinned: E2E, said: NEW_E2E, routeId: null, primary: true };
  a.e.say({ hubKeyChanged: e2eChanged });
  await tick();
  assert.equal(trusts(a.e), 1, "a key not kept anywhere waits on the person");
  a.sync.trustHubKey();
  assert.equal(trusts(a.e), 2);
  a.e.say({ hubKeyChanged: null, hubKey: NEW, e2eKey: NEW_E2E });
  flush();
  assert.deepEqual(JSON.parse(store.getItem("pill.hub")).keys, { hub: NEW, e2e: NEW_E2E });
});

/** Devices' `connectionOf` and `waysInUse`, compiled alone (as Places' row "Connection" reads them), with `str` from ui.ts. */
async function waysLogic() {
  const ts = (await import("typescript")).default;
  const src = ["deviceState.ts", "Devices.tsx"].map((f) => asEnglish(readFileSync(resolve(here, "../src/settings", f), "utf8"))).join("\n");
  const cut = (head) => {
    const at = src.indexOf(head);
    assert.ok(at >= 0, head);
    return src.slice(at, src.indexOf("\n}", at) + 2);
  };
  const body = [
    'const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));',
    "type Row = Record<string, unknown>;",
    cut("export function connectionOf"),
    cut("export function waysInUse"),
    "return { connectionOf, waysInUse };",
  ].join("\n").replaceAll("export ", "");
  return new Function(ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)();
}

test("the ways in use, as Places says them: the local network only while the hub listens on it, else this computer", async () => {
  const D = await waysLogic();
  const of = (connection) => D.waysInUse(D.connectionOf({ connection }));
  const relay = { on: true, available: true, hub_id: "h", hub_key: "k" };
  const lanOn = { on: true, found: "http://192.168.1.20:7420" };
  // An earlier hub says nothing of the network: taken to reach it, as before.
  assert.equal(of({}), "Local network only");
  assert.equal(of({ relay }), "pill.link and local network");
  // Listening on the network.
  assert.equal(of({ lan: lanOn }), "Local network only");
  assert.equal(of({ relay, lan: lanOn }), "pill.link and local network");
  assert.equal(of({ relay: { ...relay, url: "https://relay.example.com" }, lan: lanOn }), "Your relay and local network");
  assert.equal(of({ lan: lanOn, tailscale: { found: "hub.tail" } }), "Local network and Tailscale");
  assert.equal(of({ relay, lan: lanOn, tailscale: { found: "hub.tail" } }), "3 ways");
  // On its own machine alone: turned off, or on with no address beyond it yet.
  assert.equal(of({ lan: { on: false, found: "http://192.168.1.20:7420" } }), "This computer only");
  assert.equal(of({ lan: { on: true, setup: "Set PILL_HUB_LISTEN" } }), "This computer only");
  assert.equal(of({ relay, lan: { on: false } }), "pill.link and this computer");
  assert.equal(of({ lan: { on: false }, tailscale: { found: "hub.tail" } }), "This computer and Tailscale");
  assert.equal(of({ lan: { on: false }, custom: "https://hub.example" }), "This computer and your address");
  assert.equal(of({ relay, lan: { on: false }, tailscale: { found: "hub.tail", on: false } }), "pill.link and this computer", "Tailscale switched off is no way in use");
  assert.equal(of({ relay, lan: { on: false }, tailscale: { found: "hub.tail" }, custom: "https://hub.example" }), "4 ways");
});
