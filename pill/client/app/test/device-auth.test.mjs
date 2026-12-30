// A browser that keeps no token of its hub (`shell/deviceAuth.ts`, the feature `web_token_hardening`): moved off the one
// in `localStorage` once what stands in for it was tried, left as it was where anything fails, at one with its other
// tabs, and rid of all of it as it signs out. With no page: the browser's own keys, a store and a hub made up here.

import "../../sync/node_modules/fake-indexeddb/auto/index.mjs";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

// The sync package's module is compiled with them, so its store is the one they write.
const [D, L, C, A] = await loadMany(["shell/deviceAuth", "shell/link", "hubConfig", "../../sync/src/browserKeys"], { "@pill/sync": 'import { directRoute, isE2eKey, isHubKey, kindOfFeed, rankOf, relayRoute, wayOf } from "../../sync/src/routes";' });
const { harden, sealFresh, keepsInBrowser, watchHarden } = D;
const { HUB_KEY, authIn, forgetDevice, holdHub, isMark, markOf, openHub, resetHubForTest, unsealed } = L;
const { migrate } = C;

const HERE = "https://hub.example.com";
const TOKEN = "the-devices-own-token";
const DEVICE = "dev_01JD0000000000000000000016";
const PAIRED = { url: "wss://hub.example.com/", token: TOKEN, device: DEVICE };
const RELAYED = { url: "https://pill.link/pair/h1", token: TOKEN, device: DEVICE, mode: "relay", relayUrl: "https://pill.link", hubId: "h1", hubKey: "A".repeat(43) };

let kept;
const asked = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
  asked.length = 0;
  resetHubForTest();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.localStorage;
});

/** The hub's `/session/…`: `cookies` false where the browser keeps none, so the cookie given never comes back. */
function hubSessions({ up = true, cookies = true } = {}) {
  let cookie = false;
  globalThis.fetch = async (url, init) => {
    const what = String(url).split("/").at(-1);
    asked.push({ url: String(url), token: init.headers["x-pill-token"] ?? null, bind: init.headers["x-pill-bind"] });
    if (!up) throw new TypeError("failed to fetch");
    if (what === "start") cookie = cookies;
    if (what === "end") return new Response("{}");
    return cookie || what === "start" ? new Response(JSON.stringify({ token: "pat_1" })) : new Response("{}", { status: 401 });
  };
}

/** One tab: the config it reads and writes, and what its engine was told. */
function tab({ keeps = true, lost = [], given = null } = {}) {
  const t = { keys: [], given, lost };
  t.with = {
    origin: HERE,
    read: () => migrate(unsealed(JSON.parse(kept.get(HUB_KEY) ?? "null"))),
    write: (c) => (holdHub(c), true),
    addDeviceKey: async (key) => (t.keys.push(key), keeps ? { name: `k${t.keys.length}`, hub: "hpk_1" } : null),
    setAuth: (a) => (t.given = a),
    device: () => DEVICE,
    lost: () => t.lost,
    given: () => t.given,
  };
  return t;
}
const stored = () => JSON.parse(kept.get(HUB_KEY));
const nothingPlain = () => assert.ok(!kept.get(HUB_KEY).includes(TOKEN), kept.get(HUB_KEY));

test("a browser signed in before, on its hub's own page: a session and a key, and no token left", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  const t = tab();
  assert.equal(await harden(t.with), true);
  nothingPlain();
  const auth = authIn(stored());
  assert.deepEqual([auth.device, auth.session, auth.key, auth.sealed], [DEVICE, { origin: HERE }, { name: "k1", hub: "hpk_1" }, true]);
  assert.equal("token" in stored(), false);
  assert.deepEqual(t.given, auth);
  assert.deepEqual(asked.map((a) => [a.url, a.token]), [[`${HERE}/session/start`, TOKEN], [`${HERE}/session/token`, null]]);
  assert.equal(await A.openToken(await A.readKeys(auth.id)), TOKEN, "sealed, for a hub from before this");
  // Its next start reads a config that names the device and opens nothing, and there is nothing more to do.
  const again = migrate(JSON.parse(await openHub({ connectOnly: false })));
  assert.equal(again.token, markOf(auth));
  assert.ok(isMark(again.token));
  assert.equal(await harden(t.with), false);
  holdHub({ ...again, pinned: null });
  assert.equal("token" in stored(), false, "nor does a later write put the mark there");
});

test("through a relay there is no session to ask for: the key alone", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(RELAYED));
  assert.equal(await harden(tab().with), true);
  nothingPlain();
  assert.equal(authIn(stored()).session, undefined);
  assert.equal(asked.length, 0, "the token is sent to no page's origin");
});

test("over plain http, with no WebCrypto, the session alone", async () => {
  const subtle = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(globalThis.crypto), "subtle");
  Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
  try {
    hubSessions();
    kept.set(HUB_KEY, JSON.stringify({ ...PAIRED, url: "ws://192.168.1.4:7420/" }));
    const t = tab();
    t.with.origin = "http://192.168.1.4:7420";
    assert.equal(await harden(t.with), true);
    nothingPlain();
    const auth = authIn(stored());
    assert.deepEqual([auth.session, auth.key, auth.sealed], [{ origin: "http://192.168.1.4:7420" }, undefined, undefined]);
  } finally {
    delete globalThis.crypto.subtle;
    assert.ok(subtle && globalThis.crypto.subtle);
  }
});

test("where nothing can stand in for it the token stays, and the browser signed in", async () => {
  for (const [why, sessions, keeps] of [["not reached", { up: false }, false], ["cookies blocked, no key kept", { cookies: false }, false]]) {
    hubSessions(sessions);
    kept.set(HUB_KEY, JSON.stringify(PAIRED));
    assert.equal(await harden(tab({ keeps }).with), false, why);
    assert.equal(stored().token, TOKEN, why);
  }
  // Cookies blocked alone: the key does.
  hubSessions({ cookies: false });
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  assert.equal(await harden(tab().with), true);
  assert.deepEqual([authIn(stored()).session, !!authIn(stored()).key], [undefined, true]);
});

test("signed out while it was being moved: nothing is written back", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  const t = tab();
  t.with.addDeviceKey = async () => (kept.delete(HUB_KEY), { name: "k", hub: "hpk_1" });
  assert.equal(await harden(t.with), false);
  assert.equal(kept.has(HUB_KEY), false);
});

test("two tabs at once come to one device with one bind; a key replaced in one is taken by the other, not made again", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  const [a, b] = [tab(), tab()];
  await Promise.all([harden(a.with), harden(b.with)]);
  nothingPlain();
  assert.equal(new Set(asked.map((x) => x.bind)).size, 1);
  // The key was lost (the hub let it go), and one tab mended it.
  a.lost = ["key"];
  a.given = b.given = authIn(stored());
  assert.equal(await harden(a.with), true);
  b.lost = ["key"];
  const made = b.keys.length;
  assert.equal(await harden(b.with), true);
  assert.equal(b.keys.length, made, "it took the other's");
  assert.deepEqual(b.given, authIn(stored()));
});

test("a pairing just made is never written down plain", async () => {
  hubSessions();
  const got = await sealFresh({ ...PAIRED, hardens: true }, true, HERE);
  assert.ok(isMark(got.token) && !("hardens" in got));
  holdHub(got);
  nothingPlain();
  assert.deepEqual([got.auth.session, got.auth.sealed], [{ origin: HERE }, true]);
  const relayed = await sealFresh({ ...RELAYED, hardens: true }, true, "https://app.pill.link");
  assert.deepEqual([relayed.auth.session, relayed.auth.sealed], [undefined, true]);
  // A hub that does not offer it, and a phone or the desktop: as ever.
  assert.deepEqual(await sealFresh(PAIRED, true, HERE), PAIRED);
  assert.deepEqual(await sealFresh({ ...PAIRED, hardens: true }, false, HERE), PAIRED);
});

test("signing out lets go of the keys and the session, and of nothing of another device's", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  await harden(tab().with);
  const auth = authIn(stored());
  const seen = kept.get(HUB_KEY);
  asked.length = 0;
  assert.equal(await forgetDevice(null, undefined, seen), true);
  assert.equal(kept.has(HUB_KEY), false);
  assert.equal(await A.readKeys(auth.id), null);
  assert.deepEqual(asked.map((a) => [a.url, a.bind]), [[`${HERE}/session/end`, auth.bind]]);
  // Another tab signed in as another device since: its keys stay.
  const other = await sealFresh({ ...PAIRED, device: "dev_01JD0000000000000000000017", hardens: true }, true, HERE);
  holdHub(other);
  assert.equal(await forgetDevice(null, undefined, seen), false);
  assert.ok(await A.readKeys(other.auth.id));
});

test("a config that says nothing readable of its ways in is one with no token, never a device", () => {
  for (const auth of [null, 1, {}, { v: 2, id: "x", bind: "ab".repeat(32), device: DEVICE }, { v: 1, id: "x", bind: "zz", device: DEVICE }]) {
    assert.equal(authIn({ auth }), null);
    assert.equal(migrate(unsealed({ url: PAIRED.url, auth })), null);
  }
});

test("only a browser's own page gives its token up", () => {
  assert.equal(keepsInBrowser(false, {}), true);
  assert.equal(keepsInBrowser(true, {}), false, "the phone's shell: its vault");
  assert.equal(keepsInBrowser(false, { __pillTakeDeviceToken: () => null }), false, "the desktop app: the system's key store");
});

test("it waits for a line that has been up a while, and not at all for a hub that does not offer it", async () => {
  hubSessions();
  kept.set(HUB_KEY, JSON.stringify(PAIRED));
  const t = tab();
  const up = { line: "open", device: DEVICE, features: ["feat:web_token_hardening"] };
  const saw = watchHarden(t.with, 40);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  saw({ ...up, features: [] });
  await sleep(80);
  assert.equal(stored().token, TOKEN);
  // Dropped before its time: an update rolled back, say.
  saw(up);
  await sleep(10);
  saw({ ...up, line: "offline" });
  await sleep(80);
  assert.equal(stored().token, TOKEN);
  saw(up);
  for (let i = 0; i < 100 && "token" in stored(); i++) await sleep(10);
  nothingPlain();
});
