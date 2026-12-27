// Why the page may not reload or restart by itself now (`holdNow`, shell/Update.tsx), read from the page: the network's
// part of it. A reload asks for the line to the hub and a network; the AppImage's restart, which opens a file on this
// computer, for the line alone. WebKitGTK says `navigator.onLine === false` on some Linux computers whose own hub answers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

let line = "open";
let waiting = 0;
let typing = false;
let windows = [];
globalThis.__status = () => ({ line, waiting });
globalThis.__typing = () => typing;
const { holdNow } = await load("shell/Update", {
  "solid-js": "const createSignal = (v) => [() => v, () => {}], createEffect = () => {}, onCleanup = () => {}, untrack = (f) => f();",
  "../features": "const hasFeature = () => true;",
  "../sync": "const status = () => globalThis.__status(), useRow = () => () => undefined, useRowsLoaded = () => ({ rows: () => [], loaded: () => true });",
  "../model": "const useModel = () => ({});",
  "../fleet/data": "const live = () => false, updateFields = () => ({});",
  "../settings/notificationsModel": "const prefsOf = () => ({});",
  "../fleet/words": "const plainVersion = (v) => v;",
  "../route": "const go = () => {}, phone = () => false, place = () => ({}), settingsAt = () => ({});",
  "../dictation/record": "const dictation = () => 'idle';",
  "../kit/Toast": "const dismissToast = () => {}, toast = () => {};",
  "./whatsNewState": "const MODAL = '[aria-modal]', stampReload = () => {};",
  "./dockOn": "const dockSettled = () => true;",
  "./Announcer": "const announce = () => {};",
  "./unsaved": "const unsaved = () => false;",
  "./typing": "const isTypingActive = () => globalThis.__typing();",
  "../platform": "const screensComeWithApp = () => false;",
  "../ui": "const str = (v) => String(v ?? '');",
  "../kit/say": "const TOAST_ACTION_MS = 0;",
  "./workspace": "const desktopMode = () => 'local';",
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
