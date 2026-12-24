// The relay's byte budget on its own (`pace.ts`): what a message costs the relay, as the tunnel really seals it; what
// one message may carry; and the pacer's turns: in the order offered, a large one alone, small ones in the reserve,
// one that can never fit refused, a new line starting from nothing; an answer freeing all sent before it, and read
// receipts freeing what the hub has read before it answers.

import { test } from "node:test";
import assert from "node:assert/strict";

import "fake-indexeddb/auto";

import {
  ENVELOPE,
  NARROW_FRAGMENT,
  Pacer,
  RECEIPT_FROM,
  RELAY_IN_FLIGHT,
  RELAY_IN_FLIGHT_512,
  RELAY_IN_FLIGHT_WIDE,
  RELAY_MESSAGE_MOST,
  RELAY_MESSAGE_MOST_512,
  RELAY_MESSAGE_MOST_WIDE,
  RELAY_SMALL,
  WIDEST_FRAGMENT,
  base64Cost,
  base64Most,
  relayCost,
} from "../src/pace.js";
import type { Turn } from "../src/pace.js";
import { IdbDisk, keptOffDevice } from "../src/disk.js";
import { Sealer, sealMessage } from "../src/pill_link/tunnel.js";

const KiB = 1024;
const MiB = 1024 * KiB;
/** What the Cloudflare relay holds of one stream before it closes the line (4029), and the hub's credit. */
const DO_STREAM_MOST = 1 * MiB;
const WINDOW = 64 * KiB;

test("a message costs the relay exactly what the tunnel seals of it, plus 128 a frame", () => {
  const sealer = new Sealer(new Uint8Array(32).fill(3));
  for (const n of [1, 100, 16 * KiB - 1, 16 * KiB, 16 * KiB + 1, 700 * KiB + 3, 2 * MiB]) {
    const sealed = sealMessage(sealer, new Uint8Array(n)).reduce((sum, f) => sum + f.length + 128, 0);
    assert.equal(relayCost(n), sealed, `a message of ${n} bytes`);
  }
});

test("the budget leaves the relay room; one message alone stays under what the relay holds", () => {
  assert.ok(RELAY_IN_FLIGHT < RELAY_MESSAGE_MOST);
  assert.ok(DO_STREAM_MOST - RELAY_MESSAGE_MOST >= WINDOW, "a window's room past the largest message");
  assert.ok(DO_STREAM_MOST - RELAY_IN_FLIGHT >= 4 * WINDOW, "four windows past the budget");
  // A 512 KiB upload piece fits the budget once, not twice.
  assert.ok(base64Cost(512 * KiB) <= RELAY_IN_FLIGHT);
  assert.ok(2 * base64Cost(512 * KiB) > RELAY_IN_FLIGHT);
  // The most one message carries as base64: exactly at the edge.
  const most = base64Most();
  assert.ok(base64Cost(most) <= RELAY_MESSAGE_MOST);
  assert.ok(base64Cost(most + 1) > RELAY_MESSAGE_MOST);
  assert.ok(most > 700 * KiB && most < 740 * KiB, `${most}`);
  assert.equal(base64Most(base64Cost(1000)), 1000 + 2, "base64 comes in threes");
  assert.equal(base64Cost(0), relayCost(ENVELOPE));
});

test("a message sealed in 512 KiB fragments costs the relay exactly what the tunnel seals of it; 16 KiB unless said", () => {
  const wide = new Sealer(new Uint8Array(32).fill(4), null, WIDEST_FRAGMENT);
  for (const n of [1, 512 * KiB - 1, 512 * KiB, 512 * KiB + 1, 2 * MiB + 9]) {
    const sealed = sealMessage(wide, new Uint8Array(n)).reduce((sum, f) => sum + f.length + 128, 0);
    assert.equal(relayCost(n, WIDEST_FRAGMENT), sealed, `a message of ${n} bytes`);
  }
  // Left out (or less than version 1's), the cost is version 1's: the most frames, never too little.
  assert.equal(relayCost(MiB), relayCost(MiB, NARROW_FRAGMENT));
  assert.equal(relayCost(MiB, 0), relayCost(MiB));
  assert.ok(relayCost(MiB, WIDEST_FRAGMENT) < relayCost(MiB));
});

test("a relay's tier sets the bounds: 16 KiB and 256 KiB as ever, 512 KiB holds 8 MiB a stream", () => {
  assert.equal(RELAY_IN_FLIGHT, 768 * KiB);
  assert.equal(RELAY_MESSAGE_MOST, 960 * KiB);
  assert.equal(RELAY_IN_FLIGHT_WIDE, 3 * MiB);
  assert.equal(RELAY_MESSAGE_MOST_WIDE, 4 * MiB - 256 * KiB);
  assert.equal(RELAY_IN_FLIGHT_512, 6 * MiB);
  assert.equal(RELAY_MESSAGE_MOST_512, 8 * MiB - 256 * KiB);
  // The same room left as the narrower tiers leave: a quarter of the stream past the budget, a margin past one message.
  assert.ok(8 * MiB - RELAY_MESSAGE_MOST_512 >= 4 * WINDOW);
  assert.ok(8 * MiB - RELAY_IN_FLIGHT_512 >= 8 * MiB / 4);

  const p = new Pacer<string>(() => true);
  const bounds = () => [p.most, p.messageMost, p.fragment];
  p.reset(true, WIDEST_FRAGMENT);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT_512, RELAY_MESSAGE_MOST_512, WIDEST_FRAGMENT], "512 KiB");
  p.reset(true, 256 * KiB);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT_WIDE, RELAY_MESSAGE_MOST_WIDE, NARROW_FRAGMENT], "256 KiB: as before, costs at 16 KiB");
  p.reset(true, 64 * KiB);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT_WIDE, RELAY_MESSAGE_MOST_WIDE, NARROW_FRAGMENT], "past 16 KiB, under 512 KiB: wide");
  p.reset(true, true);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT_WIDE, RELAY_MESSAGE_MOST_WIDE, NARROW_FRAGMENT], "wide said as a flag");
  p.reset(true, NARROW_FRAGMENT);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT, RELAY_MESSAGE_MOST, NARROW_FRAGMENT], "16 KiB");
  p.reset(true);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT, RELAY_MESSAGE_MOST, NARROW_FRAGMENT], "not known: narrow");
  p.reset(true, WIDEST_FRAGMENT);
  p.reset(false);
  assert.deepEqual(bounds(), [RELAY_IN_FLIGHT, RELAY_MESSAGE_MOST, NARROW_FRAGMENT], "a direct line after a 512 KiB one");

  // On the 512 KiB tier: eleven binary upload pieces (510 KiB and their command, one fragment each) fit, a twelfth waits.
  p.reset(true, WIDEST_FRAGMENT);
  const piece = relayCost(512 * KiB - 64, WIDEST_FRAGMENT);
  for (let i = 0; i < 11; i++) assert.equal(p.offer(`u${i}`, piece, `u${i}`), "go", `piece ${i}`);
  assert.equal(p.offer("u11", piece, "u11"), "wait");
  assert.equal(p.tooLarge(RELAY_MESSAGE_MOST_512), false);
  assert.equal(p.tooLarge(RELAY_MESSAGE_MOST_512 + 1), true);
  // The same pieces on a 256 KiB line: five go, as before.
  p.reset(true, 256 * KiB);
  const old = relayCost(512 * KiB - 64);
  for (let i = 0; i < 5; i++) assert.equal(p.offer(`v${i}`, old, `v${i}`), "go", `piece ${i}`);
  assert.equal(p.offer("v5", old, "v5"), "wait");
});

/** A pacer whose sends are noted; `fail` makes the next ones fail. */
function pacer(most = 100, messageMost = 150, small = 10) {
  const sent: string[] = [];
  let fail = false;
  const p = new Pacer<string>((turn: Turn<string>) => (fail ? false : (sent.push(turn.item), true)), most, messageMost, small);
  return { p, sent, failNext: (on: boolean) => (fail = on) };
}

test("off, everything goes at once and nothing is held", () => {
  const { p } = pacer();
  assert.equal(p.offer("a", 1_000, "a"), "go");
  assert.equal(p.offer("b", 1_000, "b"), "go");
  assert.equal(p.inFlight, 0);
  assert.equal(p.tooLarge(1_000), false);
});

test("on: in the order offered; a small one never jumps a waiting one; one larger than the budget goes alone", () => {
  const { p, sent } = pacer();
  p.reset(true);
  assert.equal(p.offer("a", 60, "a"), "go");
  assert.equal(p.offer("b", 60, "b"), "wait");
  assert.equal(p.offer("c", 5, "c"), "wait", "behind b, though it fits");
  assert.equal(p.inFlight, 60);
  assert.equal(p.waiting, 2);
  p.answered("a");
  assert.deepEqual(sent, ["b", "c"]);
  assert.equal(p.inFlight, 65);
  p.answered("a");
  assert.equal(p.inFlight, 65, "answered once, however often said");
  p.answered("nobody");
  assert.equal(p.inFlight, 65);
  assert.equal(p.offer("big", 140, "big"), "wait", "larger than the budget: waits for nothing held");
  p.answered("b");
  p.answered("c");
  assert.deepEqual(sent, ["b", "c", "big"]);
  assert.equal(p.inFlight, 140);
  p.answered("big");
  assert.equal(p.inFlight, 0);
});

test("on: small ones go into the reserve while a large one waits for its answer, up to the most one message may", () => {
  const { p } = pacer(100, 150, 10);
  p.reset(true);
  assert.equal(p.offer("big", 130, "big"), "go");
  assert.equal(p.offer("s1", 10, "s1"), "go", "small, within 150");
  assert.equal(p.offer("s2", 10, "s2"), "go");
  assert.equal(p.offer("s3", 10, "s3"), "wait", "160 would pass 150");
  assert.equal(p.offer("mid", 11, "mid"), "wait");
  assert.equal(p.waiting, 2);
  p.answered("s2");
  assert.equal(p.waiting, 0, "s2's answer says big and s1 were read too: s3 and mid go");
  assert.equal(p.inFlight, 10 + 11);
});

test("on: an answer frees what it answers and everything sent before it, never what went after", () => {
  const { p, sent } = pacer(100, 150, 10);
  p.reset(true);
  assert.equal(p.offer("a", 40, "a"), "go");
  assert.equal(p.offer("b", 40, "b"), "go");
  assert.equal(p.offer("c", 15, "c"), "go");
  assert.equal(p.offer("d", 40, "d"), "wait");
  p.answered("b");
  assert.equal(p.inFlight, 15 + 40, "a and b let go; c held; d went");
  assert.deepEqual(sent, ["d"]);
  p.answered("a");
  assert.equal(p.inFlight, 55, "a was let go already");
  p.answered("d");
  assert.equal(p.inFlight, 0, "d went after c: c was read before it");
});

test("on: a read receipt is due only while one waits behind bytes held, one at a time; its pong frees what went before it", () => {
  const { p, sent } = pacer(100, 150, 10);
  assert.equal(p.receipt(), null, "off: never");
  p.reset(true);
  assert.equal(p.offer("a", 60, "a"), "go");
  assert.equal(p.receipt(), null, "nothing waits");
  assert.equal(p.offer("b", 60, "b"), "wait");
  const n = p.receipt();
  assert.ok(n !== null && n > RECEIPT_FROM, `numbered apart from keepalives: ${n}`);
  assert.equal(p.receipt(), null, "one on its way already");
  p.receipted(1);
  p.receipted(n! + 1);
  assert.equal(p.inFlight, 60, "a keepalive's pong, or another number, frees nothing");
  p.receipted(n!);
  assert.deepEqual(sent, ["b"], "a was read: b goes before a is answered");
  assert.equal(p.inFlight, 60);
  p.receipted(n!);
  assert.equal(p.inFlight, 60, "once only");
  assert.equal(p.offer("c", 60, "c"), "wait");
  const m = p.receipt();
  assert.ok(m !== null && m > n!, "a new one, never reused");
  // b's answer comes before the receipt's pong: b is let go, c goes; the pong then frees only what went before it.
  p.answered("b");
  assert.deepEqual(sent, ["b", "c"]);
  p.receipted(m!);
  assert.equal(p.inFlight, 60, "c went after the receipt: still held");
  // A new line forgets the receipt on its way.
  assert.equal(p.offer("d", 60, "d"), "wait");
  const k = p.receipt();
  p.reset(true);
  p.receipted(k!);
  assert.equal(p.inFlight, 0);
  assert.equal(p.offer("e", 60, "e"), "go");
  assert.equal(p.offer("f", 60, "f"), "wait");
  assert.notEqual(p.receipt(), null, "due again on the new line");
});

test("on: a long run of failed sends neither recurses nor loses the frame that failed", () => {
  const { p, sent, failNext } = pacer(100, 150, 10);
  p.reset(true);
  assert.equal(p.offer("a", 90, "a"), "go");
  for (let i = 0; i < 10_000; i++) assert.equal(p.offer(`w${i}`, 90, `w${i}`), "wait");
  failNext(true);
  p.answered("a");
  assert.equal(p.inFlight, 0);
  assert.equal(p.waiting, 10_000, "the first stays first, for the next line");
  failNext(false);
  const back = p.reset(true);
  assert.equal(back[0]!.key, "w0");
  assert.deepEqual(sent, []);
});

test("on: one that can never fit is refused before it goes; a send that fails holds nothing; a new line starts afresh", () => {
  const { p, sent, failNext } = pacer();
  p.reset(true);
  assert.equal(p.tooLarge(151), true);
  assert.equal(p.offer("huge", 151, "huge"), "too_large");
  assert.equal(p.inFlight, 0);
  assert.equal(p.waiting, 0);
  assert.equal(p.offer("a", 90, "a"), "go");
  assert.equal(p.offer("b", 90, "b"), "wait");
  failNext(true);
  p.answered("a");
  assert.equal(p.inFlight, 0, "b could not go: nothing held for it");
  assert.equal(p.waiting, 1, "b stays first");
  failNext(false);
  assert.equal(p.offer("c", 90, "c"), "wait", "behind b");
  p.unsent("nobody");
  const back = p.reset(false);
  assert.deepEqual(back.map((t) => t.key), ["b", "c"], "what waited is given back, in order");
  assert.equal(p.inFlight, 0);
  assert.equal(p.on, false);
  p.answered("b");
  assert.deepEqual(sent, [], "nothing goes after a reset");
  // A send that fails as it is offered holds nothing for it, and frees nothing sent before it.
  p.reset(true);
  assert.equal(p.offer("x", 40, "x"), "go");
  assert.equal(p.offer("y", 40, "y"), "go");
  p.unsent("y");
  assert.equal(p.inFlight, 40);
});

test("a project's picture is sent from memory only: never kept on the device, never sent again after a reload", async () => {
  assert.equal(keptOffDevice("picture.upload", { data: "AAAA" }), true);
  assert.equal(keptOffDevice("attachment.upload", { data: "AAAA" }), true);
  assert.equal(keptOffDevice("project.set_icon", { project: "p", icon: { kind: "picture", at: "sha256:00" } }), false);
  const disk = new IdbDisk("kept-off-picture");
  const made = Date.now();
  await disk.putCommand({ n: 1, id: "c1", name: "picture.upload", args: { data: "A".repeat(1_000) }, made });
  await disk.putCommand({ n: 2, id: "c2", name: "thread.rename", args: { thread: "t", title: "x" }, made });
  assert.deepEqual((await disk.loadOutbox()).map((c) => c.name), ["thread.rename"]);
  await disk.replaceOutbox([
    { n: 3, id: "c3", name: "picture.upload", args: { data: "AAAA" }, made },
    { n: 4, id: "c4", name: "thread.rename", args: { thread: "t", title: "y" }, made },
  ]);
  assert.deepEqual((await disk.loadOutbox()).map((c) => c.id), ["c4"]);
  disk.close();
});
