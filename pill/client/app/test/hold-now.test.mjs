// Why the page may not reload or restart by itself now (`holdNow`, shell/Update.tsx), read from the page: the network's
// part of it. A reload asks for the line to the hub and a network; one whose hub is on this computer, and the AppImage's
// restart, which opens a file here, for the line alone. WebKitGTK says `navigator.onLine === false` on some Linux
// computers whose own hub answers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

let line = "open";
let waiting = 0;
let typing = false;
let windows = [];
globalThis.__status = () => ({ line, waiting });
globalThis.__typing = () => typing;
const { holdNow, reloadIfIdle } = await load("shell/Update", {
  "solid-js": "const createSignal = (v) => [() => v, () => {}], createEffect = () => {}, onCleanup = () => {}, untrack = (f) => f();",
  "../features": "const hasFeature = () => true;",
  "../sync": "const status = () => globalThis.__status(), useRow = () => () => undefined, useRowsLoaded = () => ({ rows: () => [], loaded: () => true });",
  "../model": "const useModel = () => ({});",
  "../fleet/data": "const live = () => false, updateFields = () => ({});",
  "../settings/notificationsModel": "const prefsOf = () => ({});",
  "../fleet/words": "const plainVersion = (v) => v;",
  "../route": "const go = () => {}, phone = () => false, place = () => ({}), settingsAt = () => ({});",
  "../dictation/record": "const dictation = () => 'idle';",
  "../kit/Toast": "const dismissToast = () => {}, isToastOpen = () => false, toast = () => {};",
  "./whatsNewState": "const MODAL = '[aria-modal]', stampReload = () => {};",
  "./dockOn": "const dockSettled = () => true;",
  "./Announcer": "const announce = () => {};",
  "./unsaved": "const unsaved = () => false;",
  "./typing": "const isTypingActive = () => globalThis.__typing();",
  "../platform": "const screensComeWithApp = () => false;",
  "../ui": "const str = (v) => String(v ?? '');",
  "../kit/say": "const TOAST_ACTION_MS = 0;",
});
globalThis.document = { querySelectorAll: () => windows };
globalThis.HTMLElement ??= class {};
const online = (is) => Object.defineProperty(globalThis, "navigator", { value: { onLine: is }, configurable: true });
const reload = () => holdNow("", { guard: false, focus: true });
const restart = () => holdNow("", { guard: false, focus: true, network: false });

test("a computer said to be offline, its hub's line open: no reload by itself, and the AppImage's restart all the same", () => {
  online(false);
  assert.equal(reload(), "unreachable");
  assert.equal(restart(), null);
  online(true);
  assert.equal(reload(), null);
  assert.equal(restart(), null);
});

const PAGE = "http://127.0.0.1:7640";
const fn = async () => ({ ok: true });
/** The page on a screen: where it came from, its shell's word on whose Pill it shows, and the hub it kept. */
function on({ origin, mode, kept }) {
  globalThis.location = { origin, href: `${origin}/`, reload: () => reloads++ };
  if (mode) globalThis.__PILL_DESKTOP__ = { workspace: { version: 1, mode, connect: fn, disconnect: fn, useThisComputer: fn, retry: fn, rename: fn } };
  else delete globalThis.__PILL_DESKTOP__;
  const store = new Map(kept ? [["pill.hub", JSON.stringify(kept)]] : []);
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }, configurable: true });
}
let reloads = 0;
const REMOTE = { url: "wss://studio.example/", device: "dev_1", token: "t" };
const HERE = [
  ["the desktop app, Pill running here", { origin: PAGE, mode: "local" }],
  ["a browser on the hub's own computer", { origin: PAGE }],
  ["the same, at localhost", { origin: "http://localhost:7640" }],
  ["the same, at [::1]", { origin: "http://[::1]:7640" }],
];
const ELSEWHERE = [
  ["the desktop app, connected to another device", { origin: PAGE, mode: "connected", kept: REMOTE }],
  ["the desktop app, choosing", { origin: PAGE, mode: "choosing" }],
  ["a browser here moved to another device's Pill", { origin: PAGE, kept: REMOTE }],
  ["a browser or home-screen app at a hub's address", { origin: "https://studio.tail1.ts.net" }],
  ["app.pill.link", { origin: "https://app.pill.link", kept: REMOTE }],
  ["the iPhone and iPad app", { origin: "capacitor://localhost", kept: REMOTE }],
  ["the Android app", { origin: "https://localhost", kept: REMOTE }],
];
/** After the hub's own update (`Updating.tsx`), and on coming back to the front (`reloadIfIdle`). */
const RELOADS = [{ guard: false, focus: false }, { guard: false, focus: true }];

test("a hub on this computer needs no network to reload from; any other does, on every screen", () => {
  online(false);
  for (const [what, page] of HERE) {
    on(page);
    for (const how of RELOADS) assert.equal(holdNow("2.0.0", how), null, what);
    line = "dialling";
    for (const how of RELOADS) assert.equal(holdNow("2.0.0", how), "unreachable", `${what}, its line down`);
    line = "open";
    waiting = 1;
    assert.equal(holdNow("2.0.0", RELOADS[0]), "waiting", what);
    waiting = 0;
    windows = [{}];
    assert.equal(holdNow("2.0.0", RELOADS[0]), "modal", what);
    windows = [];
  }
  for (const [what, page] of ELSEWHERE) {
    on(page);
    for (const how of RELOADS) assert.equal(holdNow("2.0.0", how), "unreachable", what);
    online(true);
    for (const how of RELOADS) assert.equal(holdNow("2.0.0", how), null, `${what}, online`);
    online(false);
  }
});

test("back in front, said to be offline: the page takes its own computer's update, and waits for another's", async () => {
  online(false);
  document.visibilityState = "visible";
  const kept = new Map();
  Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }, configurable: true });
  const real = [globalThis.fetch, globalThis.__status];
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, app_version: "2.0.0" }) });
  globalThis.__status = () => ({ line, waiting, updateAvailable: "2.0.0" });
  try {
    on(ELSEWHERE[0][1]);
    assert.equal(await reloadIfIdle(), false);
    on(HERE[0][1]);
    assert.equal(await reloadIfIdle(), true);
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(reloads, 1);
  } finally {
    [globalThis.fetch, globalThis.__status] = real;
  }
});

test("the restart still waits for the line, a command unanswered, a window open and a field typed in", () => {
  online(false);
  for (const l of ["connecting", "closed"]) {
    line = l;
    assert.equal(restart(), "unreachable", l);
  }
  line = "open";
  waiting = 1;
  assert.equal(restart(), "waiting");
  waiting = 0;
  windows = [{}];
  assert.equal(restart(), "modal");
  windows = [];
  typing = true;
  assert.equal(restart(), "editing");
  typing = false;
  assert.equal(restart(), null);
});
