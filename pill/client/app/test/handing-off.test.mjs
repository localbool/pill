// A thread's handoff on its way to the hub (thread/handingOff.ts): what is sent meanwhile waits for the hub's word on
// it, the latest pick's where the member picked again, and is told why when the thread did not move. A message sent
// behind it (thread/uploadSend.ts) takes that word as Send is pressed, so a refusal is heard however late the message
// could go; while it waits it can be cancelled or edited, and its words are on the device (thread/waitingWords.ts), given
// back once its page goes, though another tab had sent them just before. A pick made while another is on its way changes
// where that one takes the thread; picked back to where it runs, a refusal there is none.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load, loadMany } from "./ts.mjs";

const H = await load("thread/handingOff");

const held = () => {
  let settle;
  const answer = new Promise((r) => (settle = r));
  return { answer, settle };
};
/** Whether a promise has settled, a few turns of the queue on. */
const settled = async (p) => {
  let done = false;
  void p.then(() => (done = true));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  return done;
};

test("nothing waits on a thread that is not being handed off", async () => {
  assert.equal(H.handingOff("t0"), false);
  assert.equal(await H.handedOff("t0"), null);
});

test("a send waits until the thread moved, and only on its own thread's handoff", async () => {
  const h = held();
  H.handOff("t1", h.answer);
  assert.equal(H.handingOff("t1"), true);
  assert.equal(H.handingOff("t2"), false);
  const sent = H.handedOff("t1");
  assert.equal(await settled(sent), false, "still on its way");
  h.settle(null);
  assert.equal(await sent, null, "moved: it goes");
  assert.equal(H.handingOff("t1"), false);
});

test("a refused handoff says why to every send that waited on it, and none after it waits", async () => {
  const h = held();
  H.handOff("t1", h.answer);
  const sent = [H.handedOff("t1"), H.handedOff("t1")];
  h.settle("Antigravity needs you to sign in");
  assert.deepEqual(await Promise.all(sent), ["Antigravity needs you to sign in", "Antigravity needs you to sign in"]);
  assert.equal(H.handingOff("t1"), false);
  assert.equal(await H.handedOff("t1"), null);
});

test("picked again before the first answered: the latest pick's answer counts", async () => {
  for (const [first, last] of [["refused", null], [null, "refused"]]) {
    const [a, b] = [held(), held()];
    H.handOff("t1", a.answer);
    const sent = H.handedOff("t1");
    H.handOff("t1", b.answer);
    a.settle(first);
    assert.equal(await settled(sent), false, "the first alone lets nothing go");
    assert.equal(H.handingOff("t1"), true);
    b.settle(last);
    assert.equal(await sent, last);
    assert.equal(H.handingOff("t1"), false);
  }
});

const at = (model) => ({ harness: "claude-code", model, effort: null });
const move = (from, to) => ({ from: at(from), to: at(to), same: (a, b) => a.model === b.model });

test("where a thread is headed is the latest pick's, until it is answered", async () => {
  const [b, a] = [held(), held()];
  assert.equal(H.headedTo("t1"), null);
  void H.handOff("t1", b.answer, move("A", "B"));
  assert.equal(H.headedTo("t1").model, "B");
  void H.handOff("t1", a.answer, move("A", "A"));
  assert.equal(H.headedTo("t1").model, "A");
  b.settle(null);
  a.settle(null);
  assert.equal(await H.handedOff("t1"), null);
  assert.equal(H.headedTo("t1"), null);
});

test("picked back to where it runs: refused there is a refusal only where the pick between was taken", async () => {
  for (const [between, why] of [["B is signed out", null], [null, "A is signed out"]]) {
    const [b, a] = [held(), held()];
    const first = H.handOff("t1", b.answer, move("A", "B"));
    const back = H.handOff("t1", a.answer, move("A", "A"));
    const sent = H.handedOff("t1");
    a.settle("A is signed out");
    assert.equal(await settled(back), false, "where it stands is the first's to say");
    b.settle(between);
    assert.deepEqual([await first, await back, await sent], [between, why, why]);
  }
  // Refused anywhere else, it is said, whatever was picked before.
  const [b, c] = [held(), held()];
  void H.handOff("t1", b.answer, move("A", "B"));
  const last = H.handOff("t1", c.answer, move("A", "C"));
  b.settle("no");
  c.settle("C is signed out");
  assert.equal(await last, "C is signed out");
  // Nor is one picked alone ever taken for done, nor one that asks for another place too.
  assert.equal(await H.handOff("t1", Promise.resolve("no"), move("A", "A")), "no");
  void H.handOff("t1", Promise.resolve("no"), move("A", "B"));
  assert.equal(await H.handOff("t1", Promise.resolve("its machine is away"), { ...move("A", "A"), same: () => false }), "its machine is away");
});

test("a model picked over the composer (NoModel) is a handoff on its way, but for a role's", async () => {
  const stubs = {
    "solid-js": "const Show = null, createSignal = () => [() => '', () => {}];",
    "../model": "const useModel = () => null;",
    "../sync": "const send = (name, args) => globalThis.__send(name, args);",
    "../kit/ModelPicker": "const ModelPicker = null;",
    "../settings/state": "const openSystem = () => {};",
    "../ui": "const str = (v) => (typeof v === 'string' ? v : ''), cap = (s) => s.slice(0, 1).toUpperCase() + s.slice(1);",
    "./pickerData": "const usePickerData = () => null;",
  };
  const [N, W] = await loadMany(["thread/NoModel", "thread/handingOff"], stubs);
  const sent = [];
  let answers = [];
  globalThis.__send = (name, args) => (sent.push([name, args]), { answer: new Promise((r, no) => answers.push([r, no])) });
  try {
    const pick = { model: "Haiku 5.5", harness: "claude-code", effort: null };
    const taken = N.sendPick(null, "thr_1", pick);
    assert.deepEqual(sent, [["thread.handoff", { thread: "thr_1", model: "Haiku 5.5", harness: "claude-code" }]]);
    assert.equal(W.headedTo("thr_1").model, "Haiku 5.5");
    const words = W.onceHandedOff("thr_1");
    assert.equal(await settled(words), false, "what is sent at once waits for it");
    answers[0][0]({ ok: true });
    assert.deepEqual([await taken, await words, W.handingOff("thr_1")], [null, null, false]);
    const refused = N.sendPick(null, "thr_1", pick);
    const behind = W.onceHandedOff("thr_1");
    answers[1][0]({ ok: false, reason: "haiku is signed out" });
    assert.deepEqual([await refused, await behind], ["Haiku is signed out", "Haiku is signed out"]);
    const lost = N.sendPick(null, "thr_1", pick);
    answers[2][1](new Error("no line"));
    assert.equal(await lost, "Not saved");
    void N.sendPick({ id: "rol_1" }, "thr_1", pick);
    assert.deepEqual([sent[3][0], sent[3][1].role, W.handingOff("thr_1")], ["role.update", "rol_1", false]);
  } finally {
    delete globalThis.__send;
  }
});

// ------------------------------------------------------------------------------------- messages sent behind a handoff

const STUBS = {
  "../sync": "const lineTakesBytes = () => false, mayCrossRelay = () => false, isSlowRelay = () => false, send = () => ({ answer: Promise.resolve({ ok: true }) });",
  "../files/stream": "const directUpload = () => ({ origin: null, ticket: async () => null }), hubPipelinesUploads = () => false, relayFragment = () => 0;",
  "../attach/format": "const plainReason = (r, f) => (typeof r === 'string' && r ? r : f);",
  "../attach/transfer":
    "class UploadStopped extends Error { constructor(n) { super(`Stopped ${n}`); this.name = 'UploadStopped'; } } const DIRECT_UPLOAD_MIN = 1048576; const inTurn = (f) => f(); const pieceBytes = () => 1000; const uploadFile = (...a) => globalThis.__fakeUpload(...a);",
  "../shell/unsaved": "const holdReload = () => () => {};",
  "../shell/Announcer": "const announce = () => {};",
};
const [HO, U, M] = await loadMany(["thread/handingOff", "thread/uploadSend", "thread/composerModel"], STUBS);
const turns = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Messages sent to `thread` as its composer sends them: what went, and what the device keeps of each. */
function lane(thread) {
  const sent = [];
  const kept = new Map();
  const spokenOf = new Map();
  const put = (label, value = [label], handles = [], more = {}) =>
    U.sendWhenUploaded({
      thread, key: thread, placement: "bubble", how: "send", newThread: null, value, handles, cites: [], notes: [], refs: [], tagPicks: [], dictated: false, brief: null, carriesMore: false,
      waitsFor: () => HO.onceHandedOff(thread),
      kept: { put: (text, spoken) => void (kept.set(label, text), spokenOf.set(label, spoken)), drop: () => void kept.delete(label) },
      dispatch: async (text) => (sent.push(text), null),
      ...more,
    });
  return { sent, kept, spokenOf, put };
}
/** A file still going up, until `finish`. */
function goingUp(name) {
  let finish;
  globalThis.__fakeUpload = () => new Promise((ok, no) => (finish = (kept) => (kept ? ok({ id: `att_${"0".repeat(26)}`, name, mime: "image/png" }) : no(new Error("Couldn't upload")))));
  const handle = new U.UploadHandle(new File([new Uint8Array(4)], name, { type: "image/png" }));
  return { handle, chip: { ...M.attChip(handle.id, name, "image/png"), status: "pending" }, finish: (kept = true) => finish(kept) };
}

test("refused before the message could go: it never goes by itself, whatever it waited on; Retry sends it", async () => {
  // Its handoff refused in the same task it was sent in.
  const now = held();
  HO.handOff("r1", now.answer);
  const a = lane("r1");
  const plain = a.put("plain");
  now.settle("Not signed in");
  await turns();
  assert.deepEqual([plain.phase(), plain.error(), plain.sendFailed(), a.sent], ["error", "Not signed in", true, []]);
  U.retryOutgoing(plain.id);
  await turns();
  assert.deepEqual(a.sent, ["plain"], "asked for by the member, who was told");

  // Its file still going up as it was refused, kept or not after.
  for (const uploads of [true, false]) {
    const h = held();
    const thread = `r2-${uploads}`;
    HO.handOff(thread, h.answer);
    const b = lane(thread);
    const file = goingUp("a.png");
    const item = b.put("with a file", ["see ", file.chip], [file.handle]);
    h.settle("Not signed in");
    await turns();
    assert.equal(HO.handingOff(thread), false, "no longer on its way");
    file.finish(uploads);
    await turns();
    assert.deepEqual([item.phase(), item.error(), b.sent], ["error", "Not signed in", []]);
    U.cancelOutgoing(item.id);
  }

  // Its file failed first: the refusal is said over that, never hidden behind a Retry of the file alone.
  const h = held();
  HO.handOff("r3", h.answer);
  const c = lane("r3");
  const file = goingUp("b.png");
  const item = c.put("with a file", ["see ", file.chip], [file.handle]);
  file.finish(false);
  await turns();
  assert.deepEqual([item.phase(), item.sendFailed()], ["error", false]);
  h.settle("Not signed in");
  await turns();
  assert.deepEqual([item.error(), item.sendFailed(), c.sent], ["Not signed in", true, []]);
  U.cancelOutgoing(item.id);
});

test("two sent behind a refused handoff: the first cancelled, the second still never goes by itself", async () => {
  const h = held();
  HO.handOff("two", h.answer);
  const { sent, put } = lane("two");
  const [first, second] = [put("one"), put("two")];
  h.settle("Not signed in");
  await turns();
  assert.deepEqual([first, second].map((i) => [i.phase(), i.error()]), [["error", "Not signed in"], ["error", "Not signed in"]]);
  U.cancelOutgoing(first.id);
  await turns();
  assert.deepEqual([second.phase(), sent], ["error", []]);
  U.cancelOutgoing(second.id);
  assert.equal(U.outgoing().length, 0);
});

test("taken: they go in order once the thread moved; one picked again meanwhile is waited for too", async () => {
  const [h, later] = [held(), held()];
  HO.handOff("ok", h.answer);
  const { sent, kept, put } = lane("ok");
  put("one");
  put("two");
  HO.handOff("ok", later.answer);
  h.settle(null);
  await turns();
  assert.deepEqual(sent, [], "the latest pick is not answered yet");
  later.settle(null);
  await turns();
  assert.deepEqual(sent, ["one", "two"]);
  assert.equal(kept.size, 0, "theirs is the outbox now");

  // Sent before the pick, its file still going up: it waits for that one as it would go.
  const file = goingUp("c.png");
  put("a file", [file.chip], [file.handle]);
  const after = held();
  HO.handOff("ok", after.answer);
  file.finish();
  await turns();
  assert.equal(sent.length, 2);
  after.settle(null);
  await turns();
  assert.equal(sent.length, 3);
});

test("while it waits it is not being sent: Cancel and Edit take it back, its words on the device until then", async () => {
  const h = held();
  HO.handOff("wait", h.answer);
  const { sent, kept, put } = lane("wait");
  const file = goingUp("d.png");
  const [one, two] = [put("one"), put("two", ["two ", file.chip], [file.handle])];
  await turns();
  assert.deepEqual([one.phase(), two.phase()], ["uploading", "uploading"]);
  assert.deepEqual([...kept], [["one", "one"], ["two", "two "]], "at once, but for a file only this page has");
  file.finish();
  await turns();
  assert.match(kept.get("two"), /^two \[\[pill:att:att_0+:d\.png\]\]$/, "the hub has it now");
  U.cancelOutgoing(one.id);
  assert.deepEqual([...kept.keys()], ["two"]);
  assert.equal(U.editOutgoing(two.id), "wait");
  assert.equal(U.editBackFor("wait").value[0], "two ");
  U.takeEditBack("wait");
  assert.equal(kept.size, 0);
  h.settle(null);
  await turns();
  assert.deepEqual([sent, U.outgoing().length], [[], 0], "taken back: never sent");

  // Refused: kept until the member says what becomes of it.
  const no = held();
  HO.handOff("wait", no.answer);
  const item = put("kept");
  no.settle("Not signed in");
  await turns();
  assert.deepEqual([...kept.keys()], ["kept"]);
  U.retryOutgoing(item.id);
  await turns();
  assert.deepEqual([sent, kept.size], [["kept"], 0]);
});

test("words its dictation wrote down while it waited are kept as spoken", async () => {
  const h = held();
  HO.handOff("said", h.answer);
  const { kept, spokenOf, put } = lane("said");
  let state = "transcribing";
  let changed;
  const handle = { state: () => state, active: () => state === "transcribing", text: () => (state === "done" ? "spoken words" : null), error: () => null, cleanupWarning: () => null, cancel: () => {}, listen: (fn) => ((changed = fn), () => {}) };
  const item = put("typed", ["typed "], [], { dictation: { handle, caret: null } });
  put("aloud", ["aloud"], [], { dictated: true });
  put("by hand", ["by hand"]);
  // It waits on its handoff only once its words are written down; the handoff is on its way all the while.
  state = "done";
  changed();
  await turns();
  assert.match(kept.get("typed"), /spoken words/);
  assert.deepEqual([...spokenOf], [["typed", true], ["aloud", true], ["by hand", false]]);
  for (const i of [...U.outgoing()]) if (i.thread === "said") U.cancelOutgoing(i.id);
  assert.equal(kept.size, 0);
  assert.ok(item);
});

const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const draft = (words, more = {}) => ({ words, dictated: false, cites: [], notes: [], refs: [], pastes: [], ...more });
/**
 * A device's store and locks, as every tab of the app has them: `page` opens a tab, `closed` closes those open so far
 * (their locks go to whoever waits). No tab hears of another's writes: a `storage` event comes later, or never.
 */
async function onADevice(run) {
  const store = new Map();
  const was = { localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"), navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  put("localStorage", { get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) });
  // Each lock's holders and those waiting, first come first served.
  const queues = new Map();
  let holders = [];
  put("navigator", {
    locks: {
      request: (name, run) => {
        const ran = (queues.get(name) ?? Promise.resolve()).then(() => Promise.race([run(), new Promise((r) => holders.push(r))]));
        queues.set(name, ran.catch(() => {}));
        return ran;
      },
    },
  });
  const page = () => loadMany(["thread/waitingWords", "drafts"], { "./attach/entities": 'const entityOf = () => undefined; const resolveIds = () => {}; const titleNow = () => "";' });
  const closed = () => {
    for (const release of holders) release();
    holders = [];
  };
  try {
    await run({ store, page, closed });
  } finally {
    for (const [name, d] of Object.entries(was)) d ? Object.defineProperty(globalThis, name, d) : delete globalThis[name];
  }
}

test("a page gone with words waiting: they come back to their thread's draft, before what it holds, once", () =>
  onADevice(async ({ store, page, closed }) => {
    const [W1] = await page();
    const [one, two, gone] = [W1.waitingWords(T), W1.waitingWords(T), W1.waitingWords(T)];
    one.put(draft("first", { notes: [{ id: "n1" }] }));
    two.put(draft("second", { dictated: true }));
    gone.put(draft("sent since"));
    gone.drop();
    await turns();

    const [W2, D2] = await page();
    D2.keepDraft(T, "typed after");
    assert.deepEqual(D2.draftedThreads(), [T], "never drawn as a draft of its own");
    const given = W2.giveBackWaiting();
    await turns();
    assert.equal(D2.draftOf(T), "typed after", "its page still runs: it will send them");

    // The page goes, and its lock with it.
    closed();
    await given;
    const whole = "first\n\nsecond\n\ntyped after";
    assert.equal(D2.draftOf(T), whole);
    assert.deepEqual([D2.partOf("notes", T), D2.dictatedOf(T)], [[{ id: "n1" }], true]);
    assert.ok(![...store.keys()].some((k) => k.includes("waiting:")), [...store.keys()].join());
    await W2.giveBackWaiting();
    assert.equal(D2.draftOf(T), whole, "once");
    const [W3, D3] = await page();
    await W3.giveBackWaiting();
    assert.equal(D3.draftOf(T), whole, "in every tab");
  }));

test("words given back that were spoken are said to be before they are there, for a composer open on the draft", () =>
  onADevice(async ({ store, page, closed }) => {
    const [W1] = await page();
    W1.waitingWords(T).put(draft("spoken", { dictated: true }));
    // Nothing said, but a comment: it says nothing of the words typed there.
    W1.waitingWords("thr_01ARZ3NDEKTSV4RRFFQ69G5FBB").put(draft("", { dictated: true, notes: [{ id: "n1" }] }));
    await turns();
    const [W2, D2] = await page();
    D2.keepDraft("thr_01ARZ3NDEKTSV4RRFFQ69G5FBB", "typed");
    const given = W2.giveBackWaiting();
    await turns();
    const wrote = [];
    const set = store.set.bind(store);
    store.set = (k, v) => (wrote.push(k), set(k, v));
    closed();
    await given;
    const [said, words] = [wrote.indexOf(`pill:dictated:${T}`), wrote.indexOf(`pill:draft:${T}`)];
    assert.ok(said >= 0 && said < words, wrote.join());
    assert.deepEqual([D2.draftOf(T), D2.dictatedOf(T)], ["spoken", true]);
    assert.deepEqual([D2.draftOf("thr_01ARZ3NDEKTSV4RRFFQ69G5FBB"), D2.dictatedOf("thr_01ARZ3NDEKTSV4RRFFQ69G5FBB")], ["typed", false]);
  }));

test("a page that sent its words just before it went: nothing of them comes back, though this one never heard they went", () =>
  onADevice(async ({ store, page, closed }) => {
    const [W1, D1] = await page();
    const [sent, left] = [W1.waitingWords(T), W1.waitingWords(T)];
    sent.put(draft("sent", { notes: [{ id: "n1" }] }));
    left.put(draft("left"));
    await turns();
    const [W2, D2] = await page();
    assert.equal(D2.draftOf(T), "");
    const given = W2.giveBackWaiting();
    await turns();
    // What it had read of them, and of the draft, is from before.
    sent.drop();
    D1.keepDraft(T, "typed there since");
    closed();
    await given;
    assert.equal(D2.draftOf(T), "left\n\ntyped there since");
    assert.deepEqual(D2.partOf("notes", T), []);
    assert.ok(![...store.keys()].some((k) => k.includes("waiting:")), [...store.keys()].join());
  }));

test("what was given back to a draft is told from any other change of it", () =>
  onADevice(async ({ page, closed }) => {
    const [W1] = await page();
    for (const words of ["first", " second,\n\nof two parts "]) W1.waitingWords(T).put(draft(words));
    await turns();
    const [W2, D2] = await page();
    const before = (was, now = D2.draftOf(T)) => W2.givenBefore(T, was, now);
    D2.keepDraft(T, "typed");
    assert.equal(before("typed"), "");
    const given = W2.giveBackWaiting();
    await turns();
    closed();
    await given;
    const both = "first\n\nsecond,\n\nof two parts";
    assert.equal(before("typed"), both);
    assert.equal(before("typed", "typed more"), "", "typed on, in another tab");
    assert.equal(before("typed", "untyped"), "");
    assert.equal(before("typed", ""), "", "thrown away");
    // Given to a draft of nothing, it is known as what waited; anything else is another tab's own typing.
    assert.equal(before("", both), both);
    assert.equal(before("", "first"), "first");
    assert.equal(before("", "first of all"), "");
    assert.equal(before("", `${both}\n\nand more`), "");
    assert.equal(W2.givenBefore("thr_01ARZ3NDEKTSV4RRFFQ69G5FBB", "", "first"), "", "another thread's");
  }));

test("words another tab has just left waiting are known as such, though this one has not heard of them yet", () =>
  onADevice(async ({ page }) => {
    const [[W1], [W2, D2]] = [await page(), await page()];
    // This page's look at the store is from before they were there.
    assert.equal(D2.draftOf(T), "");
    W1.waitingWords(T).put(draft("first"));
    await turns();
    assert.equal(W2.givenBefore(T, "", "first"), "first");
    assert.equal(W2.givenBefore(T, "", "firs"), "");
  }));
