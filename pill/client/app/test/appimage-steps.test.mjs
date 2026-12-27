// The add and the restart as Home's card and Settings press them (`useAppImageSteps`, shell/AppImagePrompt.tsx), the
// hook itself with the shell stood in. No update of the app downloads by itself while an add pressed here is to end in a
// restart (`restartSoon`): said only for as long as the part of the page it was pressed on is there, however it ends.
// The restart asks for no network (the stand-in's `holdNow` holds one that does): Pill opens again from a file here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const at = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createRoot, flush } = await import(at);
let threads = [];
let read = true;
globalThis.__threads = () => ({ rows: () => threads, loaded: () => read });
const [{ useAppImageSteps, restartStops }, { restartSoon }, { followAppImage }] = await loadMany(["shell/AppImagePrompt", "shell/appImage", "shell/appImageShell"], {
  "solid-js": `import { Show, createEffect, createSignal, onCleanup, untrack } from "${at}";`,
  "../features": "const hasFeature = () => true;",
  "../appearance/motion": "const lessMotion = () => false;",
  "../onboarding/host": "const guideDecided = () => true;",
  "../route": "const place = () => ({ screen: { kind: 'none' } });",
  "../settings/Overlay": "const Confirm = () => null;",
  "../sync": "const useRowsLoaded = () => globalThis.__threads();",
  "../kit/say": "const TOAST_ACTION_MS = 0;",
  "../kit/Toast": "const toast = () => {};",
  "../ui": "const Ic = () => null, str = (v) => String(v ?? '');",
  "./Announcer": "const announce = () => {};",
  "./desktopUpdater": "const underWay = () => false;",
  "./hub": "const syncSettled = () => true, useSteady = (f) => f;",
  "./Update": "const desktopUpdate = () => null, updateCardUp = () => false, holdNow = (_, { guard, focus, network }) => (!guard && focus && network === false ? null : 'unreachable');",
  "./WhatsNew": "const whatsNewHeld = () => null;",
  "./workspace": "const desktopMode = () => 'local';",
});

const NOT_ADDED = {
  state: "not_added", move_mode: "move", home: "/home/maya", running_from: "/home/maya/Downloads/Pill.AppImage", canonical_path: "/home/maya/.local/bin/Pill.AppImage",
  current_version: "1.0.1", other_copy: false, copy_there: false, other_version: null, can_replace: false, external_entry: null, bytes_done: null, bytes_total: null, bytes_needed: null, bytes_free: null,
  error_code: null, error_folder: null, prompt: true, busy: false, just_added: false, original_kept: null,
};
let state = NOT_ADDED;
let asked = [];
let hear = () => {};
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)), flush();
};
const say = async (to) => {
  hear((state = { ...state, ...to }));
  await settle();
};
const answer = (name, to = {}) => () => (asked.push(name), Promise.resolve((state = { ...state, ...to })));
globalThis.__PILL_TEST__ = true;
globalThis.__PILL_TEST_APPIMAGE__ = {
  version: 1, getState: () => Promise.resolve(state), add: answer("add", { state: "adding" }), restart: answer("restart", { state: "restarting" }),
  remove: answer("remove"), undoRemove: answer("undoRemove"), dismiss: answer("dismiss"), ackNotice: answer("ackNotice"), onState: (cb) => ((hear = cb), () => {}),
};
followAppImage();

/** The add pressed, and under way: how the part of the page it was pressed on is left. */
async function adding() {
  await say(NOT_ADDED);
  asked = [];
  let steps;
  const leave = createRoot((dispose) => ((steps = useAppImageSteps()), dispose));
  await settle();
  assert.equal(restartSoon(), false, "nothing pressed yet");
  steps.add();
  await settle();
  assert.deepEqual(asked, ["add"]);
  assert.equal(restartSoon(), true, "an update waits");
  return leave;
}

for (const [how, to] of [["the add succeeds", { state: "restart_pending" }], ["the add fails", { state: "error", error_code: "no_space" }]]) {
  test(`left while it adds: no update waits any more, and none does once ${how}`, async () => {
    const leave = await adding();
    leave();
    await settle();
    assert.equal(restartSoon(), false, "as it is left");
    await say(to);
    assert.equal(restartSoon(), false, "and as it ends");
    assert.deepEqual(asked, ["add"], "Pill does not restart by itself");
  });
}

test("stayed on: it fails, and no update waits; it succeeds, and one waits until Pill was asked to restart", async () => {
  let leave = await adding();
  await say({ state: "error", error_code: "no_space" });
  assert.equal(restartSoon(), false);
  assert.deepEqual(asked, ["add"]);
  leave();
  leave = await adding();
  await say({ state: "restart_pending" });
  assert.deepEqual(asked, ["add", "restart"]);
  assert.equal(restartSoon(), false);
  leave();
});

// Review 1, Minor 4: threads not read yet are not none.
test("threads not read yet: Pill neither restarts by itself nor at a press, and never says that nothing stops", async () => {
  read = false;
  try {
    const leave = await adding();
    await say({ state: "restart_pending" });
    assert.deepEqual(asked, ["add"], "it waits for a press");
    assert.equal(restartSoon(), false, "and no update waits for it");
    leave();
    let steps;
    const gone = createRoot((dispose) => ((steps = useAppImageSteps()), dispose));
    assert.equal(steps.interrupts(), true);
    steps.restart();
    await settle();
    assert.deepEqual(asked, ["add"], "it asks first");
    assert.equal(restartStops([], false).busy, true, "still looking");
    read = true;
    assert.equal(steps.interrupts(), false);
    assert.equal(restartStops([], true).busy, false, "read, and none runs");
    assert.deepEqual(restartStops(["Fix login"], true).groups[0].items, ["Fix login"]);
    steps.restart();
    await settle();
    assert.deepEqual(asked, ["add", "restart"]);
    gone();
  } finally {
    read = true;
  }
});
