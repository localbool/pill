// itm_01MAN7FHVSZR8ANN8127HEAY15: a channel's page that is already open when the hub reports a fault asks which field it
// is, as one opened on the fault does, so its button reads "Change web address" and not "Try again" until it is pressed.
// The page's state (`assistant/channelCheck.ts` over `faultOf` and `faultAction`), with no page; on a real hub it is
// channel-blocked-address-shots.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
// The browser build of Solid (the package's `node` export is its server build, which tracks nothing).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const { createMemo, createRoot, createSignal, flush } = await import(SOLID);
const [{ liveCheck }] = await loadMany(["assistant/channelCheck"], { "solid-js": `import { createEffect, createSignal } from ${JSON.stringify(SOLID)};` });
const C = await load("settings/channelPlugins", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });

const FIELDS = { auth: [{ name: "api_key_id", label: "API key ID" }], settings: [{ name: "base_url", label: "Sendblue's address", kind: "url" }, { name: "from_number", label: "From number" }] };
const LINE = { name: "iMessage", plugin: "dev.pill.sendblue" };
// As the hub's Health row has it: what is wrong in words, never the kind or the field.
const GOOD = { state: "good", since: 1, reason: "ok", checked_at: 1 };
const BLOCKED = { state: "signed_out", since: 2, reason: "Pill blocks 127.0.0.1 for this plugin.", checked_at: 2 };
const NUMBER = { ...BLOCKED, reason: "+15550100 is not a line of this account.", checked_at: 3 };
const bad = (...invalid) => ({ ok: false, error_kind: "invalid_settings", invalid });
const PASSED = { ok: true };

/** An open page: `hub` moves its channel or its health; each check waits until `answer`ed (null: it could not be made). */
async function open(health, channel = LINE) {
  const settle = async () => (await new Promise((r) => setTimeout(r, 0)), flush());
  const asked = [];
  const told = [];
  const page = {};
  let dispose;
  createRoot((d) => {
    dispose = d;
    const [row, setRow] = createSignal(channel, { ownedWrite: true });
    const [check, setCheck] = createSignal(health, { ownedWrite: true });
    const live = liveCheck({
      fault: createMemo(() => C.faultOf(row(), check())),
      can: () => true,
      ask: () => new Promise((done) => asked.push(done)),
      failed: () => told.push("failed"),
    });
    page.read = () => {
      const got = live.checked();
      if (!(got ? !got.ok : C.channelState(row(), check()).fault)) return "Connected";
      return `${C.faultAction(got?.error_kind, FIELDS, got).label}${live.checking() ? ", checking" : ""}`;
    };
    page.press = async () => (void live.check(false), settle());
    page.hub = async (h, c) => (h && setCheck(h), c && setRow(c), settle());
  });
  page.answer = async (got) => (asked.shift()(got), settle());
  page.waiting = () => asked.length;
  page.told = told;
  page.close = () => dispose();
  await settle();
  return page;
}

test("a fault that arrives on an open page is asked about, and the button names its field", async () => {
  const p = await open(undefined);
  assert.equal(p.read(), "Connected");
  assert.equal(p.waiting(), 0, "a channel with no fault is not checked");
  await p.hub(GOOD);
  assert.equal(p.waiting(), 0);

  await p.hub(BLOCKED);
  assert.equal(p.read(), "Try again, checking");
  assert.equal(p.waiting(), 1, "asked with nothing pressed");
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Change web address");

  await p.hub({ ...BLOCKED, checked_at: 9 });
  assert.equal(p.waiting(), 0, "the same fault found again is not asked about again");
  assert.equal(p.read(), "Change web address");
  assert.deepEqual(p.told, [], "no toast: nobody asked");
  p.close();
});

test("a page opened on a fault asks as it opens, once", async () => {
  const p = await open(BLOCKED);
  assert.equal(p.waiting(), 1);
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Change web address");
  assert.equal(p.waiting(), 0);
  p.close();
});

test("another fault takes the first one's place, and one after a passed check is never hidden by it", async () => {
  const p = await open(BLOCKED);
  await p.answer(bad("base_url"));
  await p.hub(NUMBER);
  assert.equal(p.read(), "Try again, checking", "never the old field while the new one is asked about");
  await p.answer(bad("from_number"));
  assert.equal(p.read(), "Change from number");

  await p.press();
  await p.answer(PASSED);
  assert.equal(p.read(), "Connected", "it passed, though the hub still keeps the fault");
  await p.hub(GOOD);
  assert.equal(p.read(), "Connected");
  await p.hub({ ...BLOCKED, since: 5 });
  assert.equal(p.read(), "Try again, checking");
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Change web address");
  p.close();
});

test("Try again: names the field when the first check could not be made, and reads Connected once it is mended", async () => {
  const p = await open(GOOD);
  await p.hub(BLOCKED);
  await p.answer(null);
  assert.equal(p.read(), "Try again");
  assert.deepEqual(p.told, []);

  await p.press();
  assert.equal(p.read(), "Try again, checking");
  await p.press();
  assert.equal(p.waiting(), 1, "one check at a time");
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Change web address");
  assert.deepEqual(p.told, ["failed"], "the one the member asked for is told");

  await p.press();
  await p.answer(PASSED);
  assert.equal(p.read(), "Connected");
  assert.deepEqual(p.told, ["failed"]);
  p.close();
});

test("the hub's recovery clears a failed check, one still out too", async () => {
  const p = await open(BLOCKED);
  await p.answer(bad("base_url"));
  await p.hub(GOOD);
  assert.equal(p.read(), "Connected");

  await p.hub({ ...BLOCKED, since: 5 });
  await p.hub({ ...GOOD, since: 6 });
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Connected", "an answer about a fault that is gone");
  assert.equal(p.waiting(), 0);
  p.close();
});

test("a fault that arrives while a check is out is asked about after it", async () => {
  const p = await open(BLOCKED);
  await p.hub(NUMBER);
  assert.equal(p.waiting(), 1);
  await p.answer(bad("base_url"));
  assert.equal(p.read(), "Try again, checking", "the first answer was about another fault");
  assert.equal(p.waiting(), 1);
  await p.answer(bad("from_number"));
  assert.equal(p.read(), "Change from number");
  p.close();
});

test("a channel that is off, half made or set to a place has no fault to ask about; switched on, it has", async () => {
  const OFF = { ...LINE, line: { paused: true } };
  for (const c of [OFF, { ...LINE, setting_up: true }, { ...LINE, place: "plc_1" }]) assert.equal(C.faultOf(c, BLOCKED), "", JSON.stringify(c));
  assert.equal(C.faultOf(LINE, null), "");
  const p = await open(BLOCKED, OFF);
  assert.equal(p.waiting(), 0);
  await p.hub(null, LINE);
  assert.equal(p.waiting(), 1);
  p.close();
});

test("the channel page reads its check from there", () => {
  const lines = readFileSync(resolve(SRC, "assistant/Lines.tsx"), "utf8");
  const page = lines.slice(lines.indexOf("\nfunction ChannelPage("), lines.indexOf("\nfunction PluginPage("));
  assert.match(page, /const \{ checked, checking, check \} = liveCheck<PageCheck>\(\{\s*fault: createMemo\(\(\) => faultOf\(props\.c, health\(\)\)\),/);
  assert.match(page, /else void check\(false\);/, "Try again asks");
});
