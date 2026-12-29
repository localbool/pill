// The Assistant Hive Mind in Access (AHM-S4; spec wiki architecture/assistant-hive-mind, board waves/active #45490):
// the presets' Hive mind (Read only Off, Trusted the Trusted circle) and the tightened Contact wiki words in the
// comparison and the phone's facts; Fine-tune's Hive mind (Off, With you, Trusted circle) and Keep private from other
// contacts; every Fine-tune save saying its hive mind beside its privacy (S1 Review N4: the hub keeps a stored
// privacy when a choice says no hive mind), and a preset never sending privacy; a contact's page saying its hive mind
// and Private. The pure modules are run here, the wiring read as source, then the screens driven on the stand-in
// (`__pill.assistant.fixture()`): Approved, Requests and Pre-approve.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { openApp } from "./browser.mjs";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;
const step = (what) => console.log(`step: ${what}`);

const L = await load("assistant/logic");
/** `parts.tsx`'s words block, on its own (as contact-wikis.test.mjs reads it). */
async function words() {
  const parts = source("assistant/parts.tsx");
  const block = parts.slice(parts.indexOf("// words:start"), parts.indexOf("// words:end"));
  const js = ts.transpileModule(block, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
}
const at = (tier, caps) => ({ access: { tier, ...(caps ? { caps } : {}) } });

// ------------------------------------------------------------------ the rules, on their own

test("presets: Read only shares no hive mind, Trusted the Trusted circle, neither kept private", () => {
  assert.equal(L.PRESETS.read_only.hive_mind, "off");
  assert.equal(L.PRESETS.trusted.hive_mind, "trusted_circle");
  assert.equal(L.PRESETS.read_only.private_from_contacts, false);
  assert.equal(L.PRESETS.trusted.private_from_contacts, false);
  assert.equal(L.capsOf("owner").hive_mind, "trusted_circle");
  assert.equal(L.capsOf("blocked").hive_mind, "off");
  assert.equal(L.capsOf("blocked").private_from_contacts, false);
  assert.deepEqual(L.HIVE_MIND_OPTIONS(), [
    ["off", "Off"],
    ["with_owner", "With you"],
    ["trusted_circle", "Trusted circle"],
  ]);
  assert.deepEqual(L.WIKI_MODE_OPTIONS(), [
    ["off", "Off"],
    ["own", "Own wiki"],
    ["all_read_own_write", "Read trusted, edit own"],
    ["all_read_write", "Read & edit trusted"],
  ]);
  const keys = L.CAPS_META().map((m) => m.key);
  assert.deepEqual(keys.slice(-3), ["wiki", "hive_mind", "private_from_contacts"], "Fine-tune keeps the comparison's order, privacy last");
  assert.equal(L.CAPS_META().find((m) => m.key === "hive_mind").name, "Hive mind");
  assert.equal(L.CAPS_META().find((m) => m.key === "private_from_contacts").name, "Keep private from other contacts");
  // What Keep private says: outbound alone (S1 Review M6), and what they still see while the hive mind shares.
  assert.equal(L.CAPS_META().find((m) => m.key === "private_from_contacts").sub, "Chats, memory, wiki and notes stay between you and them");
  assert.equal(L.PRIVATE_STILL_SEES(), "They still see what is shared with them");
  for (const w of [...L.HIVE_MIND_OPTIONS().map(([, x]) => x), ...L.WIKI_MODE_OPTIONS().map(([, x]) => x), ...L.CAPS_META().flatMap((m) => [m.name, m.sub ?? ""]), L.PRIVATE_STILL_SEES()]) assert.deepEqual(L.hygiene(w), [], w);
});

test("a row's capabilities: a hive mind kept before it is Off, an unknown one too; privacy only when said", () => {
  assert.equal(L.capsFrom({ auto_reply: true }).hive_mind, "off");
  assert.equal(L.capsFrom({ hive_mind: "everyone" }).hive_mind, "off");
  assert.equal(L.capsFrom({ hive_mind: "with_owner" }).hive_mind, "with_owner");
  assert.equal(L.capsFrom({}).private_from_contacts, false);
  assert.equal(L.capsFrom({ private_from_contacts: "yes" }).private_from_contacts, false, "true alone");
  assert.equal(L.capsFrom({ private_from_contacts: true }).private_from_contacts, true);
  assert.equal(L.seedFineTune("trusted").hive_mind, "trusted_circle", "Fine-tune starts from the preset it came from");
  assert.equal(L.seedFineTune("read_only").hive_mind, "off");
  assert.equal(L.seedFineTune("custom", { hive_mind: "with_owner", private_from_contacts: true }).private_from_contacts, true);
});

test("what the hub reads a contact as: its hive mind, and whether it is kept private", () => {
  assert.equal(L.hiveMindOf(at("trusted")), "trusted_circle", "a Trusted contact from before the hive mind is in the circle");
  assert.equal(L.hiveMindOf(at("owner")), "trusted_circle");
  assert.equal(L.hiveMindOf(at("custom")), "off");
  assert.equal(L.hiveMindOf(at("custom", { hive_mind: "with_owner" })), "with_owner");
  assert.equal(L.hiveMindOf(at("read_only", { hive_mind: "trusted_circle" })), "off", "Read only is walled whatever its caps say");
  assert.equal(L.hiveMindOf(at("blocked", { hive_mind: "trusted_circle" })), "off");
  assert.equal(L.hiveMindOf({}), "off", "a contact made before tiers is Read only");
  assert.equal(L.hiveMindWords("with_owner"), "With you");
  assert.equal(L.privateOf(at("custom", { private_from_contacts: true })), true);
  assert.equal(L.privateOf(at("custom", {})), false);
  assert.equal(L.privateOf(at("owner", { private_from_contacts: true })), false, "never the owner");
  assert.equal(L.walledOf(at("read_only")), true);
  assert.equal(L.walledOf(at("blocked")), true);
  assert.equal(L.walledOf(at("custom", { private_from_contacts: true })), true);
  assert.equal(L.walledOf(at("trusted")), false);
});

test("N4: every Fine-tune save says its hive mind beside its privacy; a preset never sends privacy", () => {
  // A preset is its tier alone, whatever was being edited: never `private_from_contacts: true` (the hub refuses it).
  assert.deepEqual(L.accessArg("trusted", { ...L.capsOf("trusted"), private_from_contacts: true }), { tier: "trusted" });
  assert.deepEqual(L.accessArg("read_only", null), { tier: "read_only" });
  // Turning Keep private off: `false` and the hive mind both said, so the hub never keeps the stored `true`.
  const off = L.accessArg("custom", { ...L.capsOf("trusted"), private_from_contacts: false });
  assert.equal(off.caps.private_from_contacts, false);
  assert.equal(off.caps.hive_mind, "trusted_circle");
  assert.ok(Object.hasOwn(off.caps, "hive_mind") && Object.hasOwn(off.caps, "private_from_contacts"), J(off));
  // Even from capabilities that lost their hive mind on the way (an older row, a hand-made object): said, as Off.
  const lost = { ...L.capsOf("trusted") };
  delete lost.hive_mind;
  delete lost.private_from_contacts;
  const sent = L.accessArg("custom", lost);
  assert.equal(sent.caps.hive_mind, "off");
  assert.equal(sent.caps.private_from_contacts, false);
  assert.equal(L.accessArg("custom", { ...lost, hive_mind: "nonsense" }).caps.hive_mind, "off");
  // No capabilities: Read only's, the hive mind said.
  assert.deepEqual(L.accessArg("custom", null).caps, L.PRESETS.read_only);
  // It never shares the object it was given.
  const caps = L.capsOf("trusted");
  assert.notEqual(L.accessArg("custom", caps).caps, caps);
});

/** A save the test answers by hand: its caps, and `answer(ok, rev)`. */
function heldSends() {
  const sent = [];
  const send = (caps) => new Promise((resolve) => sent.push({ caps: { ...caps }, answer: (ok, rev) => resolve({ ok, rev }) }));
  const until = async (n) => {
    for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent.length, n, `${n} saves sent`);
  };
  return { sent, send, until };
}

test("P2-1: two quick Fine-tune edits are saved in turn, the second carrying the first", async () => {
  const { sent, send, until } = heldSends();
  let changes = 0;
  const saver = L.capsSaver(send, () => changes++);
  // The hub's row lags: it still says what it said before either save.
  const hub = { ...L.capsOf("trusted") };
  const first = saver.edit(() => hub, "private_from_contacts", true);
  const second = saver.edit(() => hub, "hive_mind", "with_owner");
  // Both show at once, before any answer.
  assert.deepEqual([saver.shown(hub).private_from_contacts, saver.shown(hub).hive_mind], [true, "with_owner"]);
  await until(1);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent.length, 1, "the second waits for the first's answer");
  assert.equal(sent[0].caps.private_from_contacts, true);
  sent[0].answer(true);
  await until(2);
  // Built when sent, from the hub's (still old) row and every edit not yet settled: Keep private is kept.
  assert.equal(sent[1].caps.private_from_contacts, true, "save 2 carries save 1's change");
  assert.equal(sent[1].caps.hive_mind, "with_owner");
  assert.equal(sent[1].caps.memory, "read_store", "the rest from the hub's row");
  sent[1].answer(true);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  // Settled: what shows is the hub's again (its row has the change by now).
  assert.deepEqual(saver.shown(hub), hub);
  assert.ok(changes >= 4, `the screen told of each change: ${changes}`);
});

test("P2-1: lowering the hive mind then flipping a switch never sends the old hive mind back", async () => {
  const { sent, send, until } = heldSends();
  const saver = L.capsSaver(send);
  const hub = { ...L.capsOf("trusted") };
  const a = saver.edit(() => hub, "hive_mind", "off");
  const b = saver.edit(() => hub, "run_tools", false);
  await until(1);
  sent[0].answer(true);
  await until(2);
  assert.equal(sent[1].caps.hive_mind, "off");
  assert.equal(sent[1].caps.run_tools, false);
  sent[1].answer(true);
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
});

test("P2-1: a refused save drops the edits waiting on it and shows the hub's again; later edits go on", async () => {
  const { sent, send, until } = heldSends();
  const saver = L.capsSaver(send);
  const hub = { ...L.capsOf("trusted") };
  const a = saver.edit(() => hub, "private_from_contacts", true);
  const b = saver.edit(() => hub, "hive_mind", "with_owner");
  await until(1);
  sent[0].answer(false);
  assert.deepEqual(await Promise.all([a, b]), [false, false], "the waiting edit was built on the refused one");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent.length, 1, "nothing more is sent");
  assert.deepEqual(saver.shown(hub), hub, "back to the hub's");
  // A thrown save is a refusal too; the queue still runs the next edit.
  const thrower = L.capsSaver(() => Promise.reject(new Error("gone")));
  assert.equal(await thrower.edit(() => hub, "memory", "off"), false);
  const c = saver.edit(() => hub, "memory", "off");
  await until(2);
  assert.equal(sent[1].caps.memory, "off");
  assert.equal(sent[1].caps.private_from_contacts, false, "the refused edit is gone");
  sent[1].answer(true);
  assert.equal(await c, true);
});

test("a saved edit stays over the row until the row has it, and the next edit is built on it", async () => {
  const { sent, send, until } = heldSends();
  // The row as the device has it: its revision, and what it says.
  let row = { rev: 5, caps: { ...L.capsOf("trusted") } };
  const saver = L.capsSaver(send, () => {}, () => row.rev);
  const shown = () => saver.shown(row.caps);
  const a = saver.edit(() => row.caps, "auto_reply", false);
  await until(1);
  sent[0].answer(true, 9);
  assert.equal(await a, true);
  assert.equal(shown().auto_reply, false, "answered, its row not here yet: never back on for a moment");
  // An edit in that gap never sends the row's old value back.
  const b = saver.edit(() => row.caps, "run_tools", false);
  await until(2);
  assert.deepEqual([sent[1].caps.auto_reply, sent[1].caps.run_tools], [false, false]);
  sent[1].answer(true, 10);
  assert.equal(await b, true);
  row = { rev: 9, caps: { ...row.caps, auto_reply: false } };
  assert.equal(shown().run_tools, false, "the first save's row is not the second's");
  row = { rev: 10, caps: { ...row.caps, run_tools: false } };
  assert.deepEqual(shown(), row.caps);
  // Changed elsewhere since: the row's, and no old edit is sent with the next one.
  row = { rev: 14, caps: { ...row.caps, auto_reply: true } };
  assert.equal(shown().auto_reply, true);
  const c = saver.edit(() => row.caps, "memory", "off");
  await until(3);
  assert.deepEqual([sent[2].caps.auto_reply, sent[2].caps.memory], [true, "off"]);
  sent[2].answer(true, 15);
  assert.equal(await c, true);
});

test("a refusal keeps the earlier edit the hub took, its row not here yet, and the next edit is built on it", async () => {
  const { sent, send, until } = heldSends();
  let row = { rev: 5, caps: { ...L.capsOf("trusted") } };
  const saver = L.capsSaver(send, () => {}, () => row.rev);
  const shown = () => saver.shown(row.caps);
  const a = saver.edit(() => row.caps, "auto_reply", false);
  await until(1);
  sent[0].answer(true, 9);
  assert.equal(await a, true);
  const b = saver.edit(() => row.caps, "run_tools", false);
  await until(2);
  sent[1].answer(false);
  assert.equal(await b, false);
  assert.deepEqual([shown().auto_reply, shown().run_tools], [false, true], "A kept, B back");
  // An edit in that gap: on A, never on the old row, and without what was refused.
  const c = saver.edit(() => row.caps, "memory", "off");
  await until(3);
  assert.deepEqual([sent[2].caps.auto_reply, sent[2].caps.run_tools, sent[2].caps.memory], [false, true, "off"]);
  // Refused too, still in the gap: A stays.
  sent[2].answer(false);
  assert.equal(await c, false);
  assert.deepEqual([shown().auto_reply, shown().run_tools, shown().memory], [false, true, "read_store"]);
  // A's row, then a change made elsewhere: the row's, never A over it.
  row = { rev: 9, caps: { ...row.caps, auto_reply: false } };
  assert.deepEqual(shown(), row.caps);
  row = { rev: 12, caps: { ...row.caps, auto_reply: true } };
  const d = saver.edit(() => row.caps, "run_tools", false);
  await until(4);
  assert.equal(sent[3].caps.auto_reply, true);
  sent[3].answer(false);
  assert.equal(await d, false);
  assert.deepEqual(shown(), row.caps, "refused with A's row here: the row's");
});

test("a refusal keeps every edit the hub took, their rows not here yet, not only the newest", async () => {
  const { sent, send, until } = heldSends();
  let row = { rev: 5, caps: { ...L.capsOf("trusted") } };
  const saver = L.capsSaver(send, () => {}, () => row.rev);
  const says = (caps) => [caps.auto_reply, caps.private_from_contacts, caps.run_tools, caps.memory];
  const shown = () => says(saver.shown(row.caps));
  /** One edit, answered: what its save said. */
  const save = async (key, value, ok, rev) => {
    const n = sent.length;
    const done = saver.edit(() => row.caps, key, value);
    await until(n + 1);
    sent[n].answer(ok, rev);
    assert.equal(await done, ok);
    return says(sent[n].caps);
  };
  assert.deepEqual(shown(), [true, false, true, "read_store"]);
  // A1, then A2, both taken before either row is here.
  await save("auto_reply", false, true, 9);
  assert.deepEqual(await save("private_from_contacts", true, true, 10), [false, true, true, "read_store"]);
  await save("run_tools", false, false);
  assert.deepEqual(shown(), [false, true, true, "read_store"], "A1 and A2 kept, B back");
  // An edit in that gap: on both, without what was refused. Refused too: both stay.
  assert.deepEqual(await save("memory", "off", false), [false, true, true, "off"]);
  assert.deepEqual(shown(), [false, true, true, "read_store"]);
  // A1's row alone: A2 is still waited for, and a refusal keeps both.
  row = { rev: 9, caps: { ...row.caps, auto_reply: false } };
  assert.deepEqual(await save("run_tools", false, false), [false, true, false, "read_store"]);
  assert.deepEqual(shown(), [false, true, true, "read_store"], "A2 kept over A1's row");
  // A2's row, then a change made elsewhere: the row's, neither edit over it.
  row = { rev: 10, caps: { ...row.caps, private_from_contacts: true } };
  assert.deepEqual(saver.shown(row.caps), row.caps);
  row = { rev: 12, caps: { ...row.caps, auto_reply: true, private_from_contacts: false } };
  assert.deepEqual(saver.shown(row.caps), row.caps);
});

test("a refusal after a hub switch or restore goes back to the new hub's row, not to an edit the old one took", async () => {
  const { sent, send, until } = heldSends();
  let rev = 900;
  const saver = L.capsSaver(send, () => {}, () => rev);
  const hub = { ...L.capsOf("trusted") };
  const a = saver.edit(() => hub, "auto_reply", false);
  await until(1);
  sent[0].answer(true, 1000);
  await a;
  // One out across the switch, refused after it.
  const b = saver.edit(() => hub, "run_tools", false);
  await until(2);
  rev = 500;
  saver.forget();
  sent[1].answer(false);
  assert.equal(await b, false);
  assert.deepEqual(saver.shown(hub), hub);
  // The new hub's own saves are kept as before.
  const c = saver.edit(() => hub, "memory", "off");
  await until(3);
  assert.deepEqual([sent[2].caps.auto_reply, sent[2].caps.run_tools], [true, true], "nothing from the old hub");
  sent[2].answer(true, 510);
  await c;
  const d = saver.edit(() => hub, "run_tools", false);
  await until(4);
  sent[3].answer(false);
  assert.equal(await d, false);
  assert.deepEqual(saver.shown(hub), { ...hub, memory: "off" });
});

test("a save that cannot be built is a refusal: false, never thrown, the earlier edit kept and the queue going on", async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { sent, send, until } = heldSends();
    const hub = { ...L.capsOf("trusted") };
    const gone = () => {
      throw new TypeError("no row");
    };
    let rev = () => 5;
    const saver = L.capsSaver(send, () => {}, () => rev());
    const a = saver.edit(() => hub, "auto_reply", false);
    await until(1);
    // Queued behind A, its row gone by the time it is sent; the one after it was built on it.
    const b = saver.edit(gone, "run_tools", false);
    const c = saver.edit(() => hub, "memory", "off");
    sent[0].answer(true, 9);
    assert.deepEqual(await Promise.all([a, b, c]), [true, false, false]);
    assert.equal(sent.length, 1, "nothing sent for it");
    assert.deepEqual(saver.shown(hub), { ...hub, auto_reply: false }, "A kept, the rest back");
    const d = saver.edit(() => hub, "memory", "off");
    await until(2);
    assert.deepEqual([sent[1].caps.auto_reply, sent[1].caps.run_tools, sent[1].caps.memory], [false, true, "off"]);
    sent[1].answer(true, 10);
    assert.equal(await d, true);
    // A pre-approval used or revoked: its revision is read off the same missing row, and throws too.
    const e = saver.edit(gone, "run_tools", false);
    rev = gone;
    assert.equal(await e, false);
    rev = () => 10;
    assert.deepEqual(saver.shown(hub), hub);
    await sleep(5);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a hub switch or restore: Fine-tune waits for no row counted before it, nor for a save out across it", async () => {
  const { sent, send, until } = heldSends();
  let rev = 900;
  const saver = L.capsSaver(send, () => {}, () => rev);
  const hub = { ...L.capsOf("trusted") };
  const a = saver.edit(() => hub, "auto_reply", false);
  await until(1);
  sent[0].answer(true, 1000);
  await a;
  rev = 500;
  assert.equal(saver.shown(hub).auto_reply, false);
  saver.forget();
  assert.equal(saver.shown(hub).auto_reply, true, "the restored hub's row");
  const b = saver.edit(() => hub, "auto_reply", false);
  await until(2);
  saver.forget();
  assert.equal(saver.shown(hub).auto_reply, false, "still on its way");
  sent[1].answer(true, 1001);
  await b;
  assert.equal(saver.shown(hub).auto_reply, true);
  for (const page of ["assistant/Approved.tsx", "assistant/Requests.tsx"]) assert.match(source(page), /onCleanup\(onHubSwitch\(\(\) => savers\.forEach\(\(s\) => s\.forget\(\)\)\)\);/, page);
});

test("P2-1: the contact page and a pre-approval save Fine-tune through one queue each", () => {
  const approved = source("assistant/Approved.tsx");
  assert.match(approved, /const setCap = \(k: CapKey, v: CapValue\) => \{\s*const cid = id\(\);\s*return saverOf\(cid\)\.edit\(\(\) => hubCapsOf\(cid\), k, v\);/);
  assert.match(approved, /const caps = \(\) => \(capsTick\(\), saverOf\(id\(\)\)\.shown\(/);
  assert.doesNotMatch(approved, /accessArg\("custom", \{ \.\.\.caps\(\)/, "never built from a row read before an earlier save landed");
  const requests = source("assistant/Requests.tsx");
  assert.match(requests, /onCap=\{\(k, v\) => \{\s*const pid = id\(\);\s*return saverOf\(pid\)\.edit\(\(\) => hubCapsOf\(pid\), k, v\);/);
  assert.doesNotMatch(requests, /accessArg\("custom", \{ \.\.\.caps\(\)/);
});

test("m1: what a private contact still sees is said while their hive mind shares or their wiki reads others", () => {
  const caps = (over) => ({ ...L.capsOf("trusted"), private_from_contacts: true, ...over });
  assert.equal(L.stillSees(caps({ hive_mind: "trusted_circle", wiki: "own" })), true);
  assert.equal(L.stillSees(caps({ hive_mind: "with_owner", wiki: "off" })), true);
  assert.equal(L.stillSees(caps({ hive_mind: "off", wiki: "all_read_own_write" })), true, "a wiki that reads trusted ones");
  assert.equal(L.stillSees(caps({ hive_mind: "off", wiki: "all_read_write" })), true);
  assert.equal(L.stillSees(caps({ hive_mind: "off", wiki: "own" })), false);
  assert.equal(L.stillSees(caps({ hive_mind: "off", wiki: "off" })), false);
  assert.equal(L.stillSees({ ...caps({ hive_mind: "trusted_circle" }), private_from_contacts: false }), false, "only when private");
  assert.match(source("assistant/parts.tsx"), /<Show when=\{m\.key === "private_from_contacts" && stillSees\(props\.caps\)\}>/);
});

test("m5: a preset picked for someone kept private says what became of it", () => {
  assert.equal(L.privacyNote("trusted", true), "No longer private from other contacts");
  // Read only walls their chats off by itself (`walledOf`): never told they are no longer private.
  assert.equal(L.privacyNote("read_only", true), "Chats still private from other contacts");
  assert.equal(L.walledOf(at("read_only")), true);
  // Nothing to say of one not kept private, nor of Fine-tune, which keeps it.
  for (const t of ["trusted", "read_only", "custom"]) assert.equal(L.privacyNote(t, false), undefined, t);
  assert.equal(L.privacyNote("custom", true), undefined);
  for (const t of ["trusted", "read_only"]) assert.deepEqual(L.hygiene(L.privacyNote(t, true)), []);
  // Read before the change is sent, and said with its Undo, on a contact's page and on a pre-approval's.
  assert.match(source("assistant/Approved.tsx"), /\[nameOf\(props\.c\), caps\(\)\.private_from_contacts\];\s*const out = await act\("assistant\.contact\.set_tier"[\s\S]*?say\(`\$\{name\} set to \$\{TIER_NAME\[x\]\}`, auditOf\(out\), privacyNote\(x, wasPrivate\)\);/);
  assert.match(source("assistant/Requests.tsx"), /\[named\(\), caps\(\)\.private_from_contacts\];\s*const out = await act\("assistant\.contact\.update_preapproval"[\s\S]*?const note = privacyNote\(x, wasPrivate\);\s*if \(out\.ok && note\) say\(/);
});

test("m3: badges are flat fills, never outlines", () => {
  const css = source("design/assistant.css");
  const badges = [...css.matchAll(/^(\.atb(?![\w-])[^{]*)\{([^}]*)\}/gm)];
  assert.ok(badges.length >= 3, "found the badge rules");
  for (const [, sel, body] of badges) assert.doesNotMatch(body, /border(?:-color|-style|-width)?:(?!0)|box-shadow|outline/, sel);
  assert.match(badges[0][2], /border:0;border-radius:999px;background:color-mix\(in srgb,var\(--text\) 11%,transparent\)/);
});

test("the comparison: a Hive mind row, and the tightened Contact wiki words", async () => {
  const W = await words();
  assert.deepEqual(
    W.CMP_ROWS().map((r) => r.name),
    ["Auto-reply", "Public lookups", "Memory", "Run tools and tasks", "Agent-to-agent communication", "Contact wiki", "Hive mind"],
  );
  assert.equal(W.cmpCell("hive_mind", L.PRESETS.read_only.hive_mind).text, "Off");
  assert.equal(W.cmpCell("hive_mind", L.PRESETS.trusted.hive_mind).text, "Trusted circle");
  assert.equal(W.cmpCell("hive_mind", "trusted_circle").yes, false, "a word, never a check");
  assert.equal(W.cmpCell("wiki", L.PRESETS.read_only.wiki).text, "Own wiki");
  assert.equal(W.cmpCell("wiki", L.PRESETS.trusted.wiki).text, "Trusted wikis, edit own");
  // The quiet cells are those that say no.
  assert.deepEqual(W.CMP_ROWS().filter((r) => W.cmpNone(W.cmpCell(r.key, L.PRESETS.read_only[r.key]))).map((r) => r.key), ["memory", "run_tools", "a2a_enabled", "hive_mind"]);
  assert.deepEqual(W.CMP_ROWS().filter((r) => W.cmpNone(W.cmpCell(r.key, L.PRESETS.trusted[r.key]))), []);
  // Fine-tune's words for each hive mind are the comparison's.
  for (const [mode, w] of L.HIVE_MIND_OPTIONS()) assert.equal(W.cmpCell("hive_mind", mode).text, w, mode);
  // The comparison reads one key of the presets for each row: every row's key is one.
  for (const r of W.CMP_ROWS()) assert.ok(Object.hasOwn(L.PRESETS.trusted, r.key), r.key);
});

test("the wiring: Fine-tune's Hive mind is a live segmented control; the page says Hive mind and Private", () => {
  const parts = source("assistant/parts.tsx");
  assert.match(parts, /<Match when=\{m\.key === "hive_mind"\}>\s*<HiveMindChoice value=\{props\.caps\.hive_mind\} who=\{props\.who\} disabled=\{props\.disabled\} live=\{props\.live\}/);
  assert.match(parts, /function HiveMindChoice[\s\S]*?useLive\([\s\S]*?<SegmentedControl[\s\S]*?aria-label=\{`Hive mind for \$\{props\.who\}`\}[\s\S]*?<Pending live=\{live\} \/>/);
  const approved = source("assistant/Approved.tsx");
  assert.match(approved, /<dt>Hive mind<\/dt>\s*<dd>\{hiveMindWords\(hiveMindOf\(props\.c\)\)\}<\/dd>/);
  assert.match(approved, /<Show when=\{!blocked\(\) && privateOf\(props\.c\)\}>\s*<Badge kind="pv" icon="i-lock">\s*Private/);
  // Every save goes through accessArg (N4): no screen builds an access of its own.
  for (const f of ["assistant/Approved.tsx", "assistant/Requests.tsx", "assistant/Preapprove.tsx"]) assert.doesNotMatch(source(f), /access: \{ tier: "custom"/, f);
  // The pill geometry: the Hive mind control's track and segments are capsules, also inside Pre-approve's sheet.
  const css = readFileSync(resolve(SRC, "design/assistant.css"), "utf8");
  assert.match(css, /\.acapl li\[data-cap=hive_mind\] \[data-slot=segmented-control\]\.aseg\.ahms\{[^}]*border-radius:999px/);
  assert.match(css, /\.acapl li\[data-cap=hive_mind\] \.aseg\.ahms>\[data-slot=segmented-control-item\]\{[^}]*border-radius:999px\}/);
});

// ------------------------------------------------------------------ the screens

async function fresh(app, { mode = "ink", width = 1440, height = 900, tab = "approved", sel = null } = {}) {
  if (width <= 600) await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
  else await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.assistant.fixture({})`);
  await go(app, tab, sel);
}
async function go(app, tab, sel = null) {
  await app.run(`__pill.go({ project: null, screen: ${J({ kind: "assistant", tab, ...(sel ? { sel } : {}) })} })`);
  await app.until(`!!document.querySelector('.asx .alp')${sel ? " && !!document.querySelector('.asx .adp .adh')" : ""}`, 15_000);
  await sleep(120);
}
const lastSent = async (app) => (await app.run(`__pill.assistant.sent()`)).at(-1);
const ACCESS = { read_only: "Read only", trusted: "Trusted", custom: "Fine-tune" };
const pickAccess = (app, within, tier) =>
  app.run(`(() => { const b = [...document.querySelectorAll(${J(within + " [data-sec=access] .aacs [data-slot=segmented-control-item]")})].find((b) => b.textContent.trim() === ${J(ACCESS[tier])}); if (!b) return false; b.click(); return true; })()`);
const HIVE = (within) => `${within} .acapl [data-cap=hive_mind] [data-slot=segmented-control-item]`;
const hiveShown = (app, within) => app.run(`[...document.querySelectorAll(${J(HIVE(within))})].filter((b) => b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent.trim())`);
const pickHive = (app, within, name) => app.run(`(() => { const b = [...document.querySelectorAll(${J(HIVE(within))})].find((b) => b.textContent.trim() === ${J(name)}); if (!b) return false; b.click(); return true; })()`);
const PRIVATE = (within) => `document.querySelector(${J(within + " .acapl [data-cap=private_from_contacts] [role=switch]")})`;
const FACTS = `Object.fromEntries([...document.querySelectorAll('.asx .adp [data-sec=facts] dl > div')].map((d) => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.trim()]))`;

test("the screens: a contact's Hive mind and Private, Fine-tune's choices and what they send, Requests and Pre-approve", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await fresh(app);
    const ALI = asId("ctc", 3);
    const PRIYA = asId("ctc", 10);
    const SAM = asId("ctc", 2);
    const OMAR = asId("ctc", 5);

    step("a Trusted contact's page: Hive mind Trusted circle; the comparison's Hive mind and Contact wiki rows");
    await go(app, "approved", SAM);
    assert.equal((await app.run(FACTS))["Hive mind"], "Trusted circle");
    assert.equal(await app.run(`!!document.querySelector('.asx .adh .atb.k-pv')`), false, "not private");
    const rows = await app.run(`[...document.querySelectorAll('.asx .adp [data-sec=access] table.acmt tbody tr')].map((r) => [r.querySelector('th').textContent, ...[...r.querySelectorAll('td')].map((d) => d.textContent.trim())])`);
    assert.deepEqual(rows.find((r) => r[0] === "Hive mind"), ["Hive mind", "Off", "Trusted circle"]);
    assert.deepEqual(rows.find((r) => r[0] === "Contact wiki"), ["Contact wiki", "Own wiki", "Trusted wikis, edit own"]);

    step("a Read-only contact's page: Hive mind Off");
    await go(app, "approved", OMAR);
    assert.equal((await app.run(FACTS))["Hive mind"], "Off");

    step("a Fine-tuned contact shared with you alone: With you, its choice drawn, not private");
    await go(app, "approved", ALI);
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind]')`);
    assert.equal((await app.run(FACTS))["Hive mind"], "With you");
    assert.deepEqual(await hiveShown(app, ".asx .adp"), ["With you"]);
    assert.equal(await app.run(`${PRIVATE(".asx .adp")}.getAttribute('aria-checked')`), "false");
    assert.equal(await app.run(`document.querySelector('.asx .adp .acapl [data-cap=hive_mind] [data-slot=segmented-control]').getAttribute('aria-label')`), "Hive mind for Ali");

    step("a press on Trusted circle sends it at once, with privacy said beside it");
    assert.ok(await pickHive(app, ".asx .adp", "Trusted circle"));
    await app.until(`__pill.assistant.sent().at(-1)?.name === 'assistant.contact.set_tier'`);
    let s = await lastSent(app);
    assert.equal(s.args.contact, ALI);
    assert.equal(s.args.access.tier, "custom");
    assert.equal(s.args.access.caps.hive_mind, "trusted_circle");
    assert.equal(s.args.access.caps.private_from_contacts, false);
    assert.equal(s.args.access.caps.memory, "read", "the rest of its capabilities kept");
    await app.until(`(${FACTS})["Hive mind"] === "Trusted circle"`);

    step("Keep private on: sent with its hive mind; the page says Private, and what they still see");
    await app.run(`${PRIVATE(".asx .adp")}.click()`);
    await app.until(`__pill.assistant.sent().at(-1)?.args?.access?.caps?.private_from_contacts === true`);
    s = await lastSent(app);
    assert.equal(s.args.access.caps.hive_mind, "trusted_circle");
    await app.until(`!!document.querySelector('.asx .adh .atb.k-pv')`);
    assert.equal(await app.run(`document.querySelector('.asx .adh .atb.k-pv').textContent.trim()`), "Private");
    assert.ok((await app.run(`document.querySelector('.asx .adp .acapl [data-cap=private_from_contacts] .acn').textContent`)).includes("They still see what is shared with them"));

    step("a Fine-tuned contact in the Trusted circle and kept private: Keep private off sends false and its hive mind (N4)");
    await go(app, "approved", PRIYA);
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=private_from_contacts]')`);
    assert.equal((await app.run(FACTS))["Hive mind"], "Trusted circle");
    assert.ok(await app.run(`!!document.querySelector('.asx .adh .atb.k-pv')`));
    assert.equal(await app.run(`${PRIVATE(".asx .adp")}.getAttribute('aria-checked')`), "true");
    await app.run(`${PRIVATE(".asx .adp")}.click()`);
    await app.until(`__pill.assistant.sent().at(-1)?.args?.access?.caps?.private_from_contacts === false`);
    s = await lastSent(app);
    assert.equal(s.args.contact, PRIYA);
    assert.equal(s.args.access.caps.hive_mind, "trusted_circle", "always said beside a cleared privacy");
    await app.until(`!document.querySelector('.asx .adh .atb.k-pv')`);

    step("moving a private contact to a preset sends the tier alone, never its privacy");
    await app.run(`${PRIVATE(".asx .adp")}.click()`);
    await app.until(`!!document.querySelector('.asx .adh .atb.k-pv')`);
    assert.ok(await pickAccess(app, ".asx .adp", "trusted"));
    await app.until(`__pill.assistant.sent().at(-1)?.args?.access?.tier === 'trusted'`);
    assert.deepEqual((await lastSent(app)).args.access, { tier: "trusted" });
    // One tap never drops their privacy unsaid (m5): the toast says so, with Undo, which brings it back.
    const TOAST = `document.querySelector('.u-toast-item[data-toast="assistant-status"]')`;
    await app.until(`!!${TOAST}?.textContent.includes("No longer private from other contacts")`);
    await app.until(`document.querySelector('[data-announcer=polite]')?.textContent.includes("set to Trusted. No longer private from other contacts")`);
    await app.until(`!document.querySelector('.asx .adh .atb.k-pv')`);
    assert.ok(await app.run(`(() => { const b = [...${TOAST}.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Undo')); if (!b) return false; b.click(); return true; })()`));
    await app.until(`!!document.querySelector('.asx .adh .atb.k-pv')`);

    step("the arrow keys only move the Hive mind choice: Enter sends it, Escape puts it back");
    await go(app, "approved", ALI);
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind]')`);
    const before = (await app.run(`__pill.assistant.sent()`)).length;
    const focusOn = (name) => app.run(`[...document.querySelectorAll(${J(HIVE(".asx .adp"))})].find((b) => b.textContent.trim() === ${J(name)}).focus()`);
    const key = async (k, code, keyCode) => {
      for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: keyCode });
    };
    const shownNow = (await hiveShown(app, ".asx .adp"))[0];
    await focusOn(shownNow);
    await key("ArrowLeft", "ArrowLeft", 37);
    await sleep(200);
    assert.equal((await app.run(`__pill.assistant.sent()`)).length, before, "an arrow sends nothing");
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind] .aapply')`);
    await key("Escape", "Escape", 27);
    await app.until(`!document.querySelector('.asx .adp .acapl [data-cap=hive_mind] .aapply')`);
    assert.deepEqual(await hiveShown(app, ".asx .adp"), [shownNow], "Escape puts it back");
    assert.equal((await app.run(`__pill.assistant.sent()`)).length, before);

    step("Requests: Fine-tune seeded from Trusted shows Trusted circle; With you goes with Approve");
    await go(app, "requests", asId("arq", 1));
    assert.ok(await pickAccess(app, ".asx .adp", "trusted"));
    await sleep(120);
    assert.ok(await pickAccess(app, ".asx .adp", "custom"));
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind]')`);
    assert.deepEqual(await hiveShown(app, ".asx .adp"), ["Trusted circle"]);
    assert.ok(await pickHive(app, ".asx .adp", "With you"));
    await app.until(`${J(J(["With you"]))} === JSON.stringify([...document.querySelectorAll(${J(HIVE(".asx .adp"))})].filter((b) => b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent.trim()))`);
    assert.ok(await app.run(`(() => { const b = [...document.querySelectorAll('.asx .adp .aacts button')].find((b) => b.textContent.trim() === 'Approve'); if (!b) return false; b.click(); return true; })()`));
    await app.until(`__pill.assistant.sent().at(-1)?.name === 'assistant.contact.approve'`);
    s = await lastSent(app);
    assert.equal(s.args.access.tier, "custom");
    assert.equal(s.args.access.caps.hive_mind, "with_owner");
    assert.equal(s.args.access.caps.private_from_contacts, false);

    step("Pre-approve: Fine-tune offers Hive mind and Keep private, and sends both");
    await app.run(`document.querySelector('.asx .apreb').click()`);
    await app.until(`!!document.querySelector('.apd form.apf')`);
    assert.ok(await app.run(`(() => { const b = [...document.querySelectorAll('.apd .aacs [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Fine-tune'); if (!b) return false; b.click(); return true; })()`));
    await app.until(`!!document.querySelector('.apd .acapl [data-cap=hive_mind]')`);
    assert.deepEqual(await hiveShown(app, ".apd"), ["Off"], "seeded from Read only");
    assert.ok(await pickHive(app, ".apd", "Trusted circle"));
    await app.run(`${PRIVATE(".apd")}.click()`);
    await app.until(`${PRIVATE(".apd")}.getAttribute('aria-checked') === 'true'`);
    const radius = await app.run(`getComputedStyle(document.querySelector('.apd .acapl [data-cap=hive_mind] [data-slot=segmented-control]')).borderTopLeftRadius`);
    assert.ok(parseFloat(radius) >= 14, `a capsule in the sheet too: ${radius}`);
    await app.run(`(() => { const i = document.querySelector('.apd input[name=handle]'); i.value = '+1 555 010 0199'; i.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`);
    await app.run(`(() => { const i = document.querySelector('.apd input[name=name]'); if (i) { i.value = 'Lena'; i.dispatchEvent(new InputEvent('input', { bubbles: true })); } })()`);
    assert.ok(await app.run(`(() => { const b = [...document.querySelectorAll('.apd .u-sheet-f button')].find((b) => b.textContent.trim() === 'Pre-approve'); if (!b) return false; b.click(); return true; })()`));
    await app.until(`__pill.assistant.sent().at(-1)?.name === 'assistant.contact.preapprove'`, 10_000);
    s = await lastSent(app);
    assert.equal(s.args.access.tier, "custom");
    assert.equal(s.args.access.caps.hive_mind, "trusted_circle");
    assert.equal(s.args.access.caps.private_from_contacts, true);
  } finally {
    await app.close();
  }
});

test("the phone: the preset's seven facts say Hive mind, and Fine-tune's Hive mind takes the row's width", async (t) => {
  const app = await openApp({ width: 390, height: 844, hover: false, signal: t.signal });
  try {
    await fresh(app, { width: 390, height: 844, tab: "approved", sel: asId("ctc", 2) });
    await app.until(`!!document.querySelector('.asx .adp [data-sec=access] dl.acmpf')`);
    const facts = await app.run(`Object.fromEntries([...document.querySelectorAll('.asx .adp [data-sec=access] dl.acmpf > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))`);
    assert.equal(Object.keys(facts).length, 7, J(facts));
    assert.equal(facts["Hive mind"], "Trusted circle");
    assert.equal(facts["Contact wiki"], "Trusted wikis, edit own");
    await go(app, "approved", asId("ctc", 3));
    await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind]')`);
    const m = await app.run(`(() => {
      const li = document.querySelector('.asx .adp .acapl [data-cap=hive_mind]');
      const seg = li.querySelector('[data-slot=segmented-control]');
      const items = [...seg.querySelectorAll('[data-slot=segmented-control-item]')].map((b) => ({ w: b.scrollWidth, cw: b.clientWidth, h: b.getBoundingClientRect().height }));
      return { li: li.getBoundingClientRect().width, seg: seg.getBoundingClientRect().width, items };
    })()`);
    assert.ok(m.seg >= m.li - 2, `the control takes the row: ${J(m)}`);
    for (const i of m.items) assert.ok(i.w <= i.cw + 1, `no segment cut: ${J(m)}`);
    assert.ok(Math.max(...m.items.map((i) => i.cw)) - Math.min(...m.items.map((i) => i.cw)) <= 2, `three equal parts: ${J(m)}`);
    // A capability's select is a pill off the card, a finger's 44 tall, ending where the switches end.
    const s = await app.run(`(() => {
      const card = document.querySelector('.asx .adp .acapl');
      const sel = card.querySelector('[data-cap=wiki] select');
      const sw = card.querySelector('[data-cap=run_tools] [role=switch]');
      return { fill: getComputedStyle(sel).backgroundColor, card: getComputedStyle(card).backgroundColor, h: sel.getBoundingClientRect().height, end: sel.getBoundingClientRect().right, sw: sw.getBoundingClientRect().right };
    })()`);
    assert.notEqual(s.fill, s.card, J(s));
    assert.ok(s.h >= 44, J(s));
    assert.ok(Math.abs(s.end - s.sw) <= 1, `one end edge: ${J(s)}`);
    // What the preset allows and what it does not are told apart by their ink (a Read-only contact's facts).
    await go(app, "approved", asId("ctc", 5));
    await app.until(`!!document.querySelector('.asx .adp [data-sec=access] dl.acmpf')`);
    const ink = await app.run(`Object.fromEntries([...document.querySelectorAll('.asx .adp [data-sec=access] dl.acmpf > div')].map((d) => [d.querySelector('dt').textContent, getComputedStyle(d.querySelector('dd')).color]))`);
    assert.notEqual(ink["Auto-reply"], ink["Memory"], J(ink));
    assert.equal(ink["Memory"], ink["Hive mind"], J(ink));
  } finally {
    await app.close();
  }
});
