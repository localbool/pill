// Needs you holds what the member answers there: never one raised to Hive
// or one held. An ask an earlier hub asked on a channel (`on_channel`, a
// legacy row) is his like any other now: nothing answers it on a channel.

import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_STUBS, load } from "./ts.mjs";

const { asksMember } = await load("model", {
  ...MODEL_STUBS,
  "./ui": "const str = (v) => (v == null ? '' : String(v));",
});

test("a legacy ask asked on a channel shows in Needs you, as any other", () => {
  const plain = { id: "ask_1", state: "open", thread: "thr_1" };
  assert.equal(asksMember(plain), true, "an ordinary ask is the member's");
  assert.equal(asksMember({ ...plain, on_channel: { channel: "Telegram", to: { kind: "user_id", address: "42" } } }), true, "a legacy channel ask is the member's to answer");
  assert.equal(asksMember({ ...plain, on_channel: { channel: "Telegram" }, for_hive: "thr_hive" }), false, "Hive's still, on a channel or not");
  assert.equal(asksMember({ ...plain, for_hive: "thr_hive" }), false, "one raised to Hive is Hive's");
  assert.equal(asksMember({ ...plain, held: 1900000000000 }), false, "one held asks nobody");
  assert.equal(asksMember({ ...plain, on_channel: null }), true, "no channel named: the member's");
});
