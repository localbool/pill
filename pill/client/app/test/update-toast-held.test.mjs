// The app's own update beside an add of its AppImage to Applications, in the banner itself (`UpdateBanner`,
// shell/Update.tsx) with the toasts' real model on a clock of the test's. "Ready to install" on the toast: its Restart
// waits for an add for as long as the toast is up, held open past its time too. And an update of the app never begins by
// itself beside an add, nor before the restart the add ends in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

let now = 1_000_000;
Date.now = () => now;
let timers = [];
const clock = { now: () => now, set: (fn, ms) => (timers.push({ fn, at: now + ms }), timers.at(-1)), clear: (t) => void (timers = timers.filter((x) => x !== t)) };

const at = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot, flush } = await import(at);
const [{ UpdateBanner, UPDATE_TOAST }, { setAppImage, setRestartSoon }, { createToastModel }, { TOAST_ACTION_MS }] = await loadMany(["shell/Update", "shell/appImage", "kit/toastModel", "kit/say"], {
  "solid-js": `import { createEffect, createSignal, onCleanup, untrack } from "${at}";`,
  "../features": "const hasFeature = () => true;",
  "../sync": "const status = () => null, useRow = () => () => ({}), useRowsLoaded = () => ({ rows: () => [], loaded: () => true });",
  "../model": "const useModel = () => ({ workspace: () => ({ release_channel: 'stable' }) });",
  "../fleet/data": "const live = () => false, updateFields = () => ({ available: null, rollout: null, autoUpdate: 'auto', autoDownload: true });",
  "../settings/notificationsModel": "const prefsOf = () => ({ updatesInApp: true });",
  "../route": "const go = () => {}, phone = () => false, place = () => ({ screen: { kind: 'home' } }), settingsAt = () => ({});",
  "../dictation/record": "const dictation = () => 'idle';",
  "../kit/Toast": "const dismissToast = (id) => globalThis.__toasts.dismiss(id), isToastOpen = (id) => globalThis.__toasts.isOpen(id), toast = (o) => globalThis.__toasts.show(o);",
  "./whatsNewState": "const MODAL = '[aria-modal]', stampReload = () => {};",
  "./dockOn": "const dockSettled = () => true;",
  "./Announcer": "const announce = () => {};",
  "./unsaved": "const unsaved = () => false;",
  "./typing": "const isTypingActive = () => false;",
  "../platform": "const screensComeWithApp = () => false;",
  "../ui": "const str = (v) => String(v ?? '');",
});

let drawn = [];
const toasts = (globalThis.__toasts = createToastModel((items) => (drawn = items), clock, { exitMs: 0 }));
const UPDATE = { current_version: "1.0.1", channel: "stable", channel_pinned: false, install_mode: "self_update", phase: "idle", version: null, published_at: null, notes: null, bytes_done: null, bytes_total: null, checked_at: 1, error_code: null };
let update = UPDATE;
let hear = () => {};
let asked = [];
const answer = (name) => () => (asked.push(name), Promise.resolve(update));
globalThis.__PILL_TEST__ = true;
globalThis.__PILL_TEST_UPDATER__ = { getState: () => Promise.resolve(update), checkNow: answer("checkNow"), download: answer("download"), cancel: answer("cancel"), restartToUpdate: answer("restartToUpdate"), setChannel: answer("setChannel"), onState: (cb) => ((hear = cb), () => {}) };

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)), flush();
};
const updater = async (to) => (hear((update = { ...UPDATE, ...to })), await settle());
const image = async (state) => (setAppImage({ state }), await settle());
const pass = async (ms) => {
  const end = now + ms;
  for (let next; (next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]); ) {
    timers = timers.filter((t) => t !== next);
    now = next.at;
    next.fn();
  }
  now = end;
  await settle();
};
const toast = () => drawn.find((t) => t.id === UPDATE_TOAST && t.on);
const restart = () => toast()?.actions[0];

/** The banner up from the start: nothing staged, nothing added. */
async function banner(run) {
  asked = [];
  await updater({});
  await image("not_added");
  setRestartSoon(false);
  const leave = createRoot((dispose) => (UpdateBanner(), dispose));
  await settle();
  try {
    await run();
  } finally {
    leave();
    toasts.release("hover");
    await settle();
  }
}

test("held open past its time, the toast's Restart waits as an add starts, and is back once it ends", () =>
  banner(async () => {
    await updater({ phase: "ready", version: "1.0.2" });
    assert.deepEqual([restart()?.label, restart()?.disabled], ["Restart", false]);
    await pass(1_000);
    toasts.hold("hover");
    await pass(TOAST_ACTION_MS * 3);
    assert.ok(toast(), "held by the pointer");
    await image("adding");
    assert.deepEqual([restart()?.label, restart()?.disabled], ["Restart", true]);
    await pass(TOAST_ACTION_MS * 3);
    await image("not_added");
    assert.equal(restart()?.disabled, false);
    toasts.release("hover");
    await pass(TOAST_ACTION_MS + 1);
    assert.equal(toast(), undefined, "let go, it leaves in its time");
  }));

test("a toast that has left, by itself or put away, is not put up again for an add", () =>
  banner(async () => {
    await updater({ phase: "ready", version: "1.0.3" });
    await image("adding");
    assert.equal(restart()?.disabled, true, "within its time too");
    await pass(TOAST_ACTION_MS + 1);
    assert.equal(toast(), undefined);
    await image("not_added");
    assert.equal(toast(), undefined, "left by itself");
    await updater({ phase: "ready", version: "1.0.4" });
    assert.ok(toast());
    toasts.dismiss(UPDATE_TOAST, true);
    await settle();
    await image("adding");
    assert.equal(toast(), undefined, "put away");
  }));

// Review 1, Minor 3: the add's end offers the update and the restart at once.
test("no update begins by itself beside an add, nor before the restart it ends in", () =>
  banner(async () => {
    setRestartSoon(true);
    await image("adding");
    await updater({ phase: "available", version: "1.0.5" });
    await image("restart_pending");
    await image("restarting");
    assert.deepEqual(asked, [], "the restart comes first");
    // It did not come to a restart: the update is taken then.
    await image("restart_pending");
    assert.deepEqual(asked, []);
    setRestartSoon(false);
    await settle();
    assert.deepEqual(asked, ["download"]);
  }));

test("an add no page asked for holds an update back for as long as it goes on", () =>
  banner(async () => {
    await image("adding");
    await updater({ phase: "available", version: "1.0.6" });
    assert.deepEqual(asked, []);
    await image("error");
    assert.deepEqual(asked, ["download"]);
  }));
