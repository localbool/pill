// The bugs TEAR-W3's seeded models found (`*.tear.ts`, pinned in `tear.pins.json`), each held here as a plain
// deterministic case under `node:test`, so the browser-free unit run guards them whatever the models' choices become:
//
//   - besideStore: an open waiting on the file's close steps never lands over a newer open (`no-stale-land`).
//   - replyQueue: a reply written again while its send is out is never dropped (`no-lost`); two Sends at once post a
//     reply once (`no-dup`); a reply dropped before its turn is never posted (`never-after-withdrawn`).
//   - setupModel: Change and "Keep it as it is" do nothing while a save is out (`one-channel`).
//
// And TEAR-W13's (`push-lifecycle.tear.ts`, `deliverable-revisions.pbt.test.mjs`):
//
//   - bridgeRuntime: a push registration asked for before the device paired anew never sends its token, and the new
//     pairing is registered, also when the old one already was (`no-old-device-token-on-repair`).
//   - returnedEdits: a tab that missed another tab's dismissal (frozen, back from the back-forward cache) never drops
//     it nor lowers it with its own write (`dismissal-monotonic`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { load, loadMany } from "./ts.mjs";

/** A promise the test settles by hand. */
const deferred = () => {
  let answer, fail;
  const promise = new Promise((a, f) => ((answer = a), (fail = f)));
  return { promise, answer, fail };
};
const settle = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

test("besideStore: an older open whose close step answers last never lands over a newer one", async () => {
  const B = await load("thread/besideStore");
  const T = "thr_1";
  const file = (id) => ({ target: { kind: "deliverable", id } });
  assert.equal(await B.openBeside(T, file("a")), true);
  // The file beside saves before it goes, slowly: each open beside it waits on its own answer.
  const checks = [];
  B.setBesideCheck(T, () => {
    const d = deferred();
    checks.push(d);
    return d.promise;
  });
  const older = B.openBeside(T, file("b"));
  const newer = B.openBeside(T, file("c"));
  await settle();
  assert.equal(checks.length, 2);
  checks[1].answer(true);
  assert.equal(await newer, true);
  assert.equal(B.besideOf(T).target.id, "c");
  checks[0].answer(true);
  assert.equal(await older, false, "the older open is dropped");
  assert.equal(B.besideOf(T).target.id, "c", "the newer file stays beside");
  // A close made while a leave's close step runs stands too.
  const leaving = B.leaveBeside(T);
  await settle();
  B.closeBeside(T);
  checks[2].answer(true);
  assert.equal(await leaving, true);
  assert.equal(B.besideOf(T), null);
});

/** The replies queue, and its sends as the app makes them: what each took is posted once the hub takes its batch. */
async function replies() {
  const R = await load("deliverables/replyQueue");
  const posted = [];
  const send = () => {
    const taken = R.takeBatchReplies("d");
    return {
      words: taken.replies.map((r) => r.body),
      take: () => (posted.push(...taken.replies.map((r) => r.body)), taken.done(true)),
      refuse: () => taken.done(false),
    };
  };
  return { R, posted, send };
}

test("replyQueue: a reply written again while its send is out waits for the next Send, never dropped", async () => {
  const { R, posted, send } = await replies();
  R.queueReply("d", "n1", "first");
  const one = send();
  R.queueReply("d", "n1", "second");
  assert.deepEqual(send().words, [], "the note's reply is on its way: the newer words wait for it");
  one.take();
  assert.deepEqual(posted, ["first"]);
  assert.equal(R.queuedReplies("d").get("n1"), "second", "the newer words still wait");
  assert.deepEqual(send().words, ["second"], "and go with the next Send");
});

test("replyQueue: two Sends at once (an ask's answer and a new thread's carry) post a reply once", async () => {
  const { R, posted, send } = await replies();
  R.queueReply("d", "n1", "once");
  const a = send();
  const b = send();
  assert.deepEqual([a.words, b.words], [["once"], []], "one Send carries it");
  b.take();
  a.take();
  assert.deepEqual(posted, ["once"]);
  assert.equal(R.queuedReplies("d").size, 0);
});

test("replyQueue: a reply dropped while an earlier one is on its way is never posted; one written again goes with its newest words", async () => {
  const { R, posted, send } = await replies();
  R.queueReply("d", "n1", "a");
  const one = send();
  R.queueReply("d", "n2", "gone");
  R.queueReply("d", "n3", "old");
  R.queueReply("d", "n2", null);
  R.queueReply("d", "n3", "new");
  const two = send();
  one.take();
  two.take();
  assert.deepEqual(posted, ["a", "new"]);
  assert.equal(R.queuedReplies("d").size, 0);
  // Dropped while its own send is out, and that send refused: it does not come back.
  R.queueReply("d", "n4", "dropped");
  const three = send();
  R.queueReply("d", "n4", null);
  three.refuse();
  assert.deepEqual(send().words, []);
});

test("setupModel: Change and Keep it as it is do nothing while a save is out, and Change is not offered then", async () => {
  const UI = { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' };
  const [, M] = await loadMany(["assistant/setup/setupWords", "assistant/setup/setupModel"], UI);
  const catalog = JSON.parse(readFileSync(new URL("./fixtures/wizard-catalog.json", import.meta.url), "utf8")).catalog;
  const entries = M.entriesOf({ plugins: catalog });
  let s = M.openAt({ kind: "add", service: "telegram" }, entries);
  assert.equal(s.open, "connect");
  s = M.next(s, { t: "check_sent" }, entries).state;
  const step = M.next(s, { t: "checked", n: s.check, answer: { ok: true, account_label: "Acme" } }, entries);
  s = step.state;
  assert.equal(s.phase, "saving");
  assert.deepEqual(step.effects, [{ save: "add" }]);
  for (const ev of [{ t: "change", step: "choose" }, { t: "change", step: "connect" }, M.phoneBack(s)]) assert.equal(M.next(s, ev, entries).state, s, `${JSON.stringify(ev)} refused while saving`);
  assert.ok(M.stepsOf(s, entries).every((v) => !v.change), "no Change offered while saving");
  // Changing a channel's keys: "Keep it as it is" waits for the save too.
  const changing = { ...s, channel: "Telegram", saved: s.entry, passed: true, changing: true };
  assert.equal(M.next(changing, { t: "keep_as_is" }, entries).state, changing);
  // The save answered, the wizard goes on, and every choice can be changed again.
  s = M.next(s, { t: "saved", channel: "Telegram" }, entries).state;
  assert.equal(s.channel, "Telegram");
  assert.ok(M.stepsOf(s, entries).some((v) => v.change));
});

test("bridgeRuntime: a registration asked for before the device paired anew never sends its token; the new pairing registers", async () => {
  const rt = await load("platform/bridgeRuntime");
  const listeners = () => ({ on: () => () => {} });
  const regs = [];
  const line = [];
  let ids = { hub: "hub_a", device: "dev_1" };
  const platform = {
    kind: "ios",
    connectOnly: true,
    push: {
      permission: async () => "granted",
      register: (hub, device) => new Promise((answer) => regs.push({ hub, device, answer })),
      unregister: async () => true,
      takeQuickAnswers: async () => [],
      notifyLocal: async () => true,
      onTokenChange: listeners().on,
    },
    share: { pending: async () => null },
    links: { launch: async () => null, onOpen: listeners().on },
    onResume: listeners().on,
    onBackground: listeners().on,
  };
  const token = (r) => ({ provider: "apns", token: `${r.device}@${r.hub}`, environment: "production", pushPub: "P".repeat(43), pushKeyId: "0123456789abcdef" });
  const r = rt.startBridgeRuntime({
    platform,
    line: { sendFocus() {}, registerPush: (x) => line.push(x.device_token), unregisterPush: () => line.push("let go"), onNotify: () => () => {}, onNotifyDismiss: () => () => {} },
    askRow: async () => undefined,
    answer: async () => true,
    open() {},
    openShare() {},
    pair() {},
    ids: () => ids,
    pushWanted: () => true,
    onCaughtUp: () => () => {},
    clock: { now: () => 0, after: () => () => {}, every: () => () => {} },
  });
  await settle();
  assert.equal(regs.length, 1);
  // Paired anew while the OS registers for the old pairing: its answer comes late, and is never sent.
  ids = { hub: "hub_b", device: "dev_2" };
  const looked = r.refreshPush();
  regs.shift().answer(token({ hub: "hub_a", device: "dev_1" }));
  await settle();
  assert.deepEqual(line, [], "the old pairing's token never reaches the line");
  assert.deepEqual([regs[0]?.hub, regs[0]?.device], ["hub_b", "dev_2"], "asked again for the pairing it is now");
  regs.shift().answer(token({ hub: "hub_b", device: "dev_2" }));
  await looked;
  await settle();
  assert.deepEqual(line, ["dev_2@hub_b"]);
  assert.equal(r.registered(), true);
  // Registered, then paired anew with nothing out: a row change registers the new pairing (not "registered already").
  ids = { hub: "hub_a", device: "dev_3" };
  const again = r.refreshPush();
  await settle();
  assert.equal(regs.length, 1, "the new pairing is asked for");
  regs.shift().answer(token({ hub: "hub_a", device: "dev_3" }));
  await again;
  assert.deepEqual(line, ["dev_2@hub_b", "dev_3@hub_a"]);
});

test("returnedEdits: a tab that missed another's dismissal never drops it, nor lowers one it had not heard", async () => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
  // Two tabs, each its own copy of the module; the storage events between them never come (a tab frozen in the back).
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const a = await load("deliverables/returnedEdits");
    const b = await load("deliverables/returnedEdits");
    a.markEditsReturned("del_1", "rev_5", 5);
    b.markEditsReturned("del_2", "rev_2", 2);
    const stored = new Map(JSON.parse(kept.get("pill.dlv.returned")));
    assert.deepEqual(stored.get("del_1"), { revision: "rev_5", seq: 5 }, "tab b's write keeps tab a's dismissal");
    assert.deepEqual(stored.get("del_2"), { revision: "rev_2", seq: 2 });
    // Tab b had not heard rev 5 was dismissed: its dismissal of rev 3 never lowers it.
    b.markEditsReturned("del_1", "rev_3", 3);
    assert.deepEqual(b.returnedRevision("del_1"), { revision: "rev_5", seq: 5 });
    assert.deepEqual(new Map(JSON.parse(kept.get("pill.dlv.returned"))).get("del_1"), { revision: "rev_5", seq: 5 });
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});
