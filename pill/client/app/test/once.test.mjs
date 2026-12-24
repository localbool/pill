// What a yes gave once: a thread asked for a setting that mints something,
// and the member's answer carries it. The screen shows the value to copy
// (a node's join command, a device's pairing link, else the token), one for
// each enrollment, and nothing for any other answer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { onceItems, onceRefused } = await load("asks/once");

const node = { kind: "enrollment", enrollment: "enr_node", what: "node", expires_at: 1, token: "pill-join-abc", join: "pill node join https://hub.tail pill-join-abc", install: "curl -fsSL https://pill.dev/install | sh" };
const device = { kind: "enrollment", enrollment: "enr_dev", what: "device", expires_at: 1, token: "pill-pair-xyz", url: "https://hub.tail/pair#pill-pair-xyz", hub_key: "k" };

test("a node's yes shows its join command", () => {
  assert.deepEqual(onceItems(node), [{ key: "enr_node", label: "Join command", value: node.join }]);
});

test("a device's yes shows its pairing link", () => {
  assert.deepEqual(onceItems(device), [{ key: "enr_dev", label: "Pairing link", value: device.url }]);
});

test("a token alone is shown as the token", () => {
  assert.deepEqual(onceItems({ kind: "enrollment", enrollment: "enr_t", what: "node", expires_at: 1, token: "pill-join-t" }), [{ key: "enr_t", label: "Join token", value: "pill-join-t" }]);
  assert.deepEqual(onceItems({ kind: "enrollment", enrollment: "enr_d", what: "device", expires_at: 1, token: "pill-pair-d" }), [{ key: "enr_d", label: "Pairing token", value: "pill-pair-d" }]);
});

test("several yeses show one each, and the same enrollment once", () => {
  const items = onceItems({ kind: "several", outputs: [node, { kind: "done" }, device, node] });
  assert.deepEqual(items.map((i) => [i.label, i.value]), [
    ["Join command", node.join],
    ["Pairing link", device.url],
  ]);
});

test("any other answer shows nothing", () => {
  for (const output of [{ kind: "done" }, { kind: "batch", answered: 2, left: 0 }, { kind: "raised", ask: {} }, null, undefined, "done", { kind: "enrollment", enrollment: "e", what: "node", expires_at: 1 }]) {
    assert.deepEqual(onceItems(output), [], JSON.stringify(output));
  }
});

test("what could not be finished beside them is said in plain lines, each once", () => {
  const output = { kind: "several", outputs: [node], refused: ["The node Office was already revoked.", " ", "The node Office was already revoked."] };
  assert.deepEqual(onceItems(output).map((i) => i.value), [node.join]);
  assert.deepEqual(onceRefused(output), ["The node Office was already revoked."]);
  assert.deepEqual(onceRefused({ kind: "several", outputs: [node] }), []);
  assert.deepEqual(onceRefused(node), []);
});

test("the hub's line for a yes not done is shown as it says it, in plain words", () => {
  // As `finish_held` writes it: the setting's name on the screen and why.
  const hub = "Your yes in Devices was kept, but it could not be done: needs an address for screens set one with first.";
  const output = { kind: "several", outputs: [node], refused: [hub] };
  assert.deepEqual(onceRefused(output), [hub]);
});

test("a line that still carries a command's name, an id or marks of code shows none of them", () => {
  const old = "the yes is recorded, but `device.pair_link` was refused: node nod_01JD0000000000000000000000 was revoked.";
  const [line] = onceRefused({ kind: "several", outputs: [], refused: [old] });
  assert.ok(!line.includes("`"), line);
  assert.ok(!line.includes("device.pair_link"), line);
  assert.ok(!line.includes("nod_01JD"), line);
  assert.equal(line, "the yes is recorded, but was refused: node was revoked.");
});

// TP-3: a thread asked to claim a channel's line, and the member's yes
// started it: the link (and its code) is his to see once, never the thread's.
test("a channel's claim shows its link and code", () => {
  const out = { kind: "channel_pairing", channel: "Telegram", show: { kind: "link", value: "https://t.me/bot?start=abc", code: "4821", expires_at: 1, ttl_ms: 600000 } };
  assert.deepEqual(onceItems(out), [
    { key: "pairing:Telegram:https://t.me/bot?start=abc", label: "Pairing link", value: "https://t.me/bot?start=abc" },
    { key: "pairing:Telegram:https://t.me/bot?start=abc:code", label: "Pairing code", value: "4821" },
  ]);
  const code = { kind: "channel_pairing", channel: "iMessage", show: { kind: "code", value: "PAIR-77", to: "+1 555 0100" } };
  assert.deepEqual(onceItems(code), [{ key: "pairing:iMessage:PAIR-77", label: "Pairing code to send to +1 555 0100", value: "PAIR-77" }]);
  assert.deepEqual(onceItems({ kind: "channel_pairing", channel: "x", show: {} }), []);
  // Beside other yeses, once each.
  assert.equal(onceItems({ kind: "several", outputs: [out, out, node] }).length, 3);
});
