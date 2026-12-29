// The iOS / Android app's signed UI update offered to the member (`shell/mobileOtaLogic.ts`): never while it is looked
// for or downloaded, at once when it is staged, put off until the app is opened again, and never with a version or notes.
//
//   node --test src/shell/mobileOtaLogic.test.mjs      (in pill/client/app, after `npm ci`)

import { test } from "node:test";
import assert from "node:assert/strict";
import { load, loadMany } from "../../test/ts.mjs";

const L = await load("shell/mobileOtaLogic");

const STAGED = { version: "1.0.2-redpill.3", commit: "abc", manifestSeq: 7, headline: null, notes: null, publishedAt: 1 };
const state = (over = {}) => ({
  enabled: true, channel: "redpill", nativeVersion: "1.0.2", bundledVersion: "1.0.2-redpill.1", activeVersion: "1.0.2-redpill.2",
  usingOta: true, checking: false, staged: null, lastCheckedAt: 1, lastError: null, rolledBackFrom: null, ...over,
});
const settle = () => new Promise((r) => setImmediate(r));

/** One launch: a prompter whose page, clock and app are the test's. `log`: what it asked for, in order. */
function launch({ apply = async () => ({ applied: true }) } = {}) {
  const timers = new Map();
  let n = 0;
  const w = { log: [], prompt: L.NO_PROMPT, held: false, timers };
  w.p = L.makeOtaPrompter({
    held: () => w.held,
    apply: () => (w.log.push("apply"), apply()),
    changed: (prompt) => (w.prompt = prompt),
    lost: () => w.log.push("lost"),
    later: (fn, ms) => {
      const id = ++n;
      timers.set(id, { fn, ms });
      return () => timers.delete(id);
    },
  });
  w.tick = (ms) => {
    for (const [id, t] of [...timers]) if (t.ms === ms) (timers.delete(id), t.fn());
  };
  w.up = () => w.prompt.staged?.version ?? null;
  return w;
}

test("nothing is offered with nothing staged, while checking, or while downloading", () => {
  const w = launch();
  w.p.heard(state());
  assert.equal(w.up(), null);
  w.p.heard(state({ checking: true }));
  assert.equal(w.up(), null);
  w.p.heard(state({ checking: true, staged: STAGED }));
  assert.equal(w.up(), null, "one staged earlier waits for the look under way to end");
  w.p.heard(state({ staged: STAGED }));
  assert.equal(w.up(), STAGED.version);
});

test("already staged as the app opens: offered at once, with no timer", () => {
  const w = launch();
  w.p.heard(state({ staged: STAGED }));
  assert.equal(w.up(), STAGED.version);
  assert.equal(w.timers.size, 0);
});

test("an app that takes no updates is offered none, whatever it says is staged", () => {
  const w = launch();
  w.p.heard(state({ enabled: false, staged: STAGED }));
  assert.equal(w.up(), null);
});

test("a look that starts while the window is up leaves it up", () => {
  const w = launch();
  w.p.heard(state({ staged: STAGED }));
  w.p.heard(state({ staged: STAGED, checking: true }));
  assert.equal(w.up(), STAGED.version);
});

test("the member typing, dictating or in another window: it waits, and comes once they are idle", () => {
  const w = launch();
  w.held = true;
  w.p.heard(state({ staged: STAGED }));
  assert.equal(w.up(), null);
  w.tick(L.OTA_RETRY_MS);
  assert.equal(w.up(), null, "still busy");
  w.held = false;
  w.tick(L.OTA_RETRY_MS);
  assert.equal(w.up(), STAGED.version);
  assert.equal(w.timers.size, 0);
});

test("Later lasts until the app is opened again, nothing is stored, and a new start offers it too", () => {
  const touched = [];
  const spy = { getItem: (k) => (touched.push(k), null), setItem: (k) => touched.push(k), removeItem: (k) => touched.push(k) };
  const saved = ["localStorage", "sessionStorage"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k] of saved) Object.defineProperty(globalThis, k, { value: spy, configurable: true, writable: true });
  try {
    const w = launch();
    w.p.heard(state({ staged: STAGED }));
    w.p.dismiss();
    assert.equal(w.up(), null);
    w.p.heard(state({ staged: STAGED, checking: true }));
    w.p.heard(state({ staged: { ...STAGED, version: "1.0.2-redpill.4" } }));
    assert.equal(w.up(), null, "not again while the app stays open");
    for (let i = 0; i < 3; i++) {
      w.p.opened();
      assert.equal(w.up(), "1.0.2-redpill.4", "opened again: offered again, every time");
      w.p.dismiss();
      assert.equal(w.up(), null);
    }
    const next = launch();
    next.p.heard(state({ staged: STAGED }));
    assert.equal(next.up(), STAGED.version);
    assert.deepEqual(touched, []);
  } finally {
    for (const [k, d] of saved) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
  }
});

test("opened again with nothing staged, or while it looks or downloads: nothing, until one is ready", () => {
  const w = launch();
  w.p.heard(state());
  w.p.opened();
  assert.equal(w.up(), null);
  w.p.heard(state({ checking: true, staged: STAGED }));
  w.p.opened();
  assert.equal(w.up(), null, "never while it looks");
  w.p.heard(state({ staged: STAGED }));
  assert.equal(w.up(), STAGED.version);
});

test("opened again over something it would interrupt: it waits, then comes", () => {
  const w = launch();
  w.p.heard(state({ staged: STAGED }));
  w.p.dismiss();
  w.held = true;
  w.p.opened();
  assert.equal(w.up(), null);
  w.held = false;
  w.tick(L.OTA_RETRY_MS);
  assert.equal(w.up(), STAGED.version);
  w.p.opened();
  assert.equal(w.up(), STAGED.version, "already up: left as it is");
});

test("Update asks for the swap once however often it is pressed", async () => {
  const w = launch();
  w.p.heard(state({ staged: STAGED }));
  void w.p.update();
  assert.equal(w.prompt.phase, "applying");
  void w.p.update();
  w.p.dismiss();
  w.p.opened();
  assert.equal(w.up(), STAGED.version, "never put away mid-swap");
  w.p.heard(state({ activeVersion: STAGED.version }));
  assert.equal(w.up(), STAGED.version, "staged no more, about to load: the window stays");
  await settle();
  assert.deepEqual(w.log, ["apply"]);
  assert.equal(w.prompt.phase, "applying", "taken: it stays so until the page goes");
  assert.equal(w.timers.size, 0);
});

test("Settings takes the update after the window was dismissed", async () => {
  const w = launch();
  w.p.heard(state({ staged: STAGED }));
  w.p.dismiss();
  await w.p.update();
  assert.deepEqual(w.log, ["apply"]);
  assert.equal(w.up(), null);
});

for (const [name, apply] of [
  ["refused", async () => ({ applied: false })],
  ["rejected", async () => Promise.reject(new Error("x"))],
  ["thrown", () => { throw new Error("x"); }],
]) {
  test(`the swap ${name}: said, and Update works again`, async () => {
    const w = launch({ apply });
    w.p.heard(state({ staged: STAGED }));
    await w.p.update();
    assert.deepEqual(w.log, ["apply"]);
    assert.deepEqual(w.prompt, { staged: STAGED, phase: "failed" });
    await w.p.update();
    assert.deepEqual(w.log, ["apply", "apply"]);
    w.p.dismiss();
    assert.deepEqual(w.prompt, L.NO_PROMPT);
  });
}

test("a swap that never answers is said to have failed, never left waiting", async () => {
  const w = launch({ apply: () => new Promise(() => {}) });
  w.p.heard(state({ staged: STAGED }));
  const done = w.p.update();
  await settle();
  w.tick(L.OTA_APPLY_MOST_MS);
  await done;
  assert.equal(w.prompt.phase, "failed");
});

test("a failed swap that left nothing staged puts the window away and says so", async () => {
  let answer;
  const w = launch({ apply: () => new Promise((r) => (answer = r)) });
  w.p.heard(state({ staged: STAGED }));
  const done = w.p.update();
  await settle();
  w.p.heard(state({ lastError: "bundle_missing" }));
  answer({ applied: false });
  await done;
  assert.equal(w.up(), null);
  assert.equal(w.log.at(-1), "lost");
});

test("Update pressed while the page holds something: refused with why, kept true while it lasts, then taken back", () => {
  const w = { why: "sending", said: [], timers: [] };
  const hold = L.makeOtaHold({ wait: () => w.why, changed: (why) => w.said.push(why), later: (fn, ms) => (w.timers.push({ fn, ms }), () => void (w.timers = w.timers.filter((t) => t.fn !== fn))) });
  const tick = () => w.timers.splice(0).forEach((t) => t.fn());
  assert.equal(hold.refuses(), true);
  assert.equal(hold.refuses(), true, "pressed again: refused again, one clock alone");
  assert.equal(w.timers.length, 1);
  tick();
  assert.equal(w.said.at(-1), "sending", "still going");
  w.why = "unsent";
  tick();
  assert.equal(w.said.at(-1), "unsent", "it failed meanwhile: said so, never still sending");
  w.why = null;
  tick();
  assert.equal(w.said.at(-1), null);
  assert.equal(w.timers.length, 0, "nothing left to look at");
  assert.equal(hold.refuses(), false);
});

test("why Update waits, and what Reset would lose: each in words that are true of it", () => {
  const kinds = (...k) => new Set(k);
  const wait = (k, unanswered = 0) => L.OTA_WAIT_WORDS[L.otaWait(k, unanswered)] ?? null;
  assert.equal(wait(kinds()), null);
  assert.equal(wait(kinds("sending")), "Still sending");
  assert.equal(wait(kinds(), 1), "Still sending", "a command the hub has not answered");
  assert.equal(wait(kinds("unsent")), "Message not sent");
  assert.equal(wait(kinds("edit")), "Unsaved changes");
  // What waits for the person first: "Still sending" would go on for good.
  assert.equal(wait(kinds("sending", "edit", "unsent"), 3), "Message not sent");
  assert.equal(wait(kinds("sending", "edit"), 3), "Unsaved changes");
  assert.equal(L.resetLoss(kinds()), "", "nothing to ask about");
  assert.equal(L.resetLoss(kinds("sending")), "What's still sending will be lost");
  assert.equal(L.resetLoss(kinds("unsent")), "Unsent messages will be lost");
  assert.equal(L.resetLoss(kinds("sending", "unsent")), "Unsent messages will be lost");
  assert.equal(L.resetLoss(kinds("edit")), "Unsaved changes will be lost");
  assert.equal(L.resetLoss(kinds("edit", "sending")), "Unsent and unsaved work will be lost");
});

/**
 * The page's own wiring (`mobileOta.ts`) with the real uploads (`thread/uploadSend.ts`) and the real hold
 * (`unsaved.ts`): what needs a page is stood in for. `g`: the app's plugin, the hub's unanswered commands, the uploads.
 */
async function wired() {
  const g = (globalThis.__otaTest = { calls: [], waiting: 0, uploads: new Map(), state: state({ staged: STAGED }) });
  g.platform = {
    kind: "ios",
    onOtaStateChanged: () => () => {},
    onResume: (fn) => ((g.resume = fn), () => (g.resume = null)),
    otaGetState: async () => g.state,
    otaConfirmBoot: async () => (g.calls.push("confirm"), { confirmed: true }),
    otaApplyStaged: async () => (g.calls.push("apply"), { applied: true }),
    otaRollbackToBundled: async () => (g.calls.push("reset"), { rolledBack: true }),
  };
  const [U, O, M] = await loadMany(["thread/uploadSend", "shell/mobileOta", "thread/composerModel"], {
    "../sync": "const g = globalThis.__otaTest, status = () => ({ waiting: g.waiting }), lineTakesBytes = () => false, mayCrossRelay = () => false, isSlowRelay = () => false, send = () => ({ answer: Promise.resolve({ ok: true }) });",
    "../files/stream": "const directUpload = () => ({ origin: null, ticket: async () => null }), hubPipelinesUploads = () => false, relayFragment = () => 0;",
    "../attach/format": "const plainReason = (r, f) => (typeof r === 'string' && r ? r : f);",
    "../attach/transfer":
      "class UploadStopped extends Error {} const DIRECT_UPLOAD_MIN = 1048576; const inTurn = (f) => f(); const pieceBytes = () => 1000; const uploadFile = (_send, file, name) => new Promise((ok, no) => globalThis.__otaTest.uploads.set(name, { ok: () => ok({ id: 'att_' + 'A'.repeat(26), name, mime: file.type }), no: () => no(new Error('Couldn\\'t upload ' + name)) }));",
    "../shell/Announcer": "const announce = () => {};",
    "../dictation/record": "const dictation = () => 'idle';",
    "../kit/Toast": "const toast = () => {};",
    "../platform": "const getPlatform = () => globalThis.__otaTest.platform, isConnectOnly = () => true;",
    "./WhatsNew": "const whatsNewHeld = () => null;",
  });
  const sendFile = async (name) => {
    const file = new U.UploadHandle(new File([new Uint8Array(3000)], name, { type: "video/mp4" }));
    const base = { thread: "thr_X", key: "thr_X", placement: "bubble", how: "send", cites: [], notes: [], refs: [], tagPicks: [], dictated: false, brief: null, about: null, carriesMore: false };
    const sent = U.sendWhenUploaded({ ...base, value: ["see ", { ...M.attChip(file.id, name, "video/mp4"), status: "pending" }], handles: [file], dispatch: async () => null });
    await settle();
    return sent;
  };
  return { g, O, U, sendFile, arrived: (name) => g.uploads.get(name).ok(), refused: (name) => g.uploads.get(name).no() };
}
/** Waits for `ok`, over the page's own once-a-second look. */
async function soon(ok, what) {
  for (let i = 0; i < 60; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
}

test("a message still uploading holds the window until it is sent; so does a command not answered", async () => {
  const { g, O, sendFile, arrived } = await wired();
  await sendFile("clip.mp4");
  const stop = O.followMobileOta(() => false);
  try {
    await new Promise((r) => setTimeout(r, L.OTA_RETRY_MS + 200));
    assert.equal(O.otaPrompt().staged, null, "not while the file goes up");
    g.waiting = 1;
    arrived("clip.mp4");
    await new Promise((r) => setTimeout(r, L.OTA_RETRY_MS + 200));
    assert.equal(O.otaPrompt().staged, null, "sent, but the hub has not answered yet");
    g.waiting = 0;
    await soon(() => O.otaPrompt().staged, "offered once nothing is on its way");
  } finally {
    stop();
  }
});

test("Update never loads the page over an upload: refused with why, true of a message that failed too, then taken", async () => {
  const { g, O, U, sendFile, arrived, refused } = await wired();
  const stop = O.followMobileOta(() => false);
  try {
    await soon(() => O.otaPrompt().staged, "offered: nothing is on its way");
    await sendFile("late.mp4");
    await O.updateMobileOta();
    await settle();
    assert.deepEqual(g.calls, [], "not asked for, nothing noted");
    assert.equal(O.otaWaiting(), "sending");
    assert.equal(O.otaPrompt().phase, "idle", "not a failure");
    arrived("late.mp4");
    await soon(() => O.otaWaiting() === null, "the word goes by itself");

    const failed = await sendFile("bad.mp4");
    await O.updateMobileOta();
    refused("bad.mp4");
    await soon(() => O.otaWaiting() === "unsent", "failed: it waits for Retry, Edit or Cancel, and says so");
    await O.updateMobileOta();
    assert.deepEqual(g.calls, [], "still held");
    U.cancelOutgoing(failed.id);
    await soon(() => O.otaWaiting() === null, "cancelled: free again");
    await O.updateMobileOta();
    assert.deepEqual(g.calls, ["apply"], "and nothing noted for What's new: that is the hub's own update's");
  } finally {
    stop();
  }
});

test("Reset is never refused: a command not answered holds nothing, and what would be lost is said for it to ask", async () => {
  const { g, O, U, sendFile, refused } = await wired();
  g.waiting = 3;
  assert.equal(O.mobileOtaResetLoss(), "", "offline, with commands waiting: at once");
  const sent = await sendFile("clip.mp4");
  assert.equal(O.mobileOtaResetLoss(), "What's still sending will be lost");
  refused("clip.mp4");
  await settle();
  assert.equal(O.mobileOtaResetLoss(), "Unsent messages will be lost");
  assert.equal(await O.resetMobileOta(), true, "asked and told to go on: it goes");
  assert.deepEqual(g.calls, ["reset"]);
  U.cancelOutgoing(sent.id);
  assert.equal(O.mobileOtaResetLoss(), "");
});

test("the start is said once, and only when asked: no clock says it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { g, O } = await wired();
  t.mock.timers.tick(60_000);
  assert.deepEqual(g.calls, [], "loaded, and nothing drawn: never said");
  O.confirmMobileOtaBoot();
  O.confirmMobileOtaBoot();
  assert.deepEqual(g.calls, ["confirm"]);
});

test("the app brought back from the background offers it again; Control Center drawn over it a moment does not", async () => {
  const { g, O, sendFile, arrived } = await wired();
  const stop = O.followMobileOta(() => false);
  try {
    await soon(() => O.otaPrompt().staged, "offered as the app starts");
    O.dismissMobileOta();
    await settle();
    assert.equal(O.otaPrompt().staged, null);
    g.resume({ fromBackground: false });
    await new Promise((r) => setTimeout(r, L.OTA_RETRY_MS + 200));
    assert.equal(O.otaPrompt().staged, null, "the app was never put away");
    await sendFile("mid.mp4");
    g.resume({ fromBackground: true });
    await new Promise((r) => setTimeout(r, L.OTA_RETRY_MS + 200));
    assert.equal(O.otaPrompt().staged, null, "opened again, but a message is still going out");
    arrived("mid.mp4");
    await soon(() => O.otaPrompt().staged, "then offered");
  } finally {
    stop();
  }
  assert.equal(g.resume, null, "let go with the frame");
});

test("Settings' status: one short token for each way it stands", () => {
  const words = (over, busy) => L.otaStatus(state(over), busy);
  assert.deepEqual(words({}), { words: "Up to date", fault: false });
  assert.deepEqual(words({}, true), { words: "Checking", fault: false });
  assert.deepEqual(words({ checking: true, staged: STAGED }), { words: "Checking", fault: false });
  assert.deepEqual(words({ staged: STAGED, lastError: "x" }), { words: "Update available", fault: false });
  assert.deepEqual(words({ lastError: "sig_invalid" }), { words: "Couldn't check", fault: true });
  assert.deepEqual(words({ rolledBackFrom: "1.0.2-redpill.3" }), { words: "Rolled back", fault: true });
  assert.deepEqual(words({ lastCheckedAt: null }), { words: "Not checked", fault: false }, "never looked: not called up to date");
});
