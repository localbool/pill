// Which style holds on a channel (chat/chat.ts, the record's `style_for`): a contact's own, else the channel's,
// else `texting`, the default for a channel no one has set a style on. A name that is no preset reads as Texting.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { styleFor, presetName } = await load("chat/chat", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });

test("a channel with no style set, and a contact with none, is written in texting", () => {
  assert.deepEqual({ ...styleFor(null, { name: "iMessage" }) }, { preset: "texting" });
  const plain = { channels: [{ channel: "iMessage" }] };
  assert.deepEqual({ ...styleFor(plain, { name: "iMessage" }) }, { preset: "texting" });
});

test("a preset name that is unset or unknown reads as Texting", () => {
  assert.equal(presetName(undefined), "Texting");
  assert.equal(presetName("bogus"), "Texting");
  assert.equal(presetName("direct"), "Direct");
});

test("a channel set to direct stays direct", () => {
  assert.deepEqual(styleFor(null, { name: "iMessage", style: { preset: "direct" } }), { preset: "direct" });
});

test("a contact's own style holds over the channel's", () => {
  const noor = { channels: [{ channel: "iMessage", style: { preset: "casual" } }] };
  assert.deepEqual(styleFor(noor, { name: "iMessage", style: { preset: "direct" } }), { preset: "casual" });
  // Their style on another channel does not reach this one.
  const elsewhere = { channels: [{ channel: "Telegram", style: { preset: "casual" } }] };
  assert.deepEqual(styleFor(elsewhere, { name: "iMessage", style: { preset: "direct" } }), { preset: "direct" });
});
