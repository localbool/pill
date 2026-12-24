// A long list's snapshot sent again: whole the first time, then only what
// changed. A reorder of ten thousand sends their order and no member's
// fields; a change sends that member; one that left is named. The page's
// copy, folded, is what a whole snapshot would say.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Pill } from "../src/client.js";
import type { Port } from "../src/client.js";
import { placeOf } from "../src/copy.js";
import { Engine } from "../src/engine.js";
import type { Row } from "../src/frames.js";
import { foldPicks } from "../src/protocol.js";
import type { Picks, PicksDelta, ToPage, ToWorker, Value } from "../src/protocol.js";
import { until } from "./hub.js";

const N = 10_000;
const spec = { kind: "thread", order: [{ field: "last_at", desc: true }, { field: "created_rev", desc: true }] };
const fields = ["state", "snoozed_until"];

const thread = (n: number, more: Row = {}): Row => ({ id: `thr_${String(n).padStart(5, "0")}`, title: `Thread ${n}`, state: "warm", last_at: 1_000 + n, created_rev: n, rev: n, ...more });

test("a snapshot sent again carries only what changed: the order on a reorder, a changed member, the ones that left", async () => {
  const channel = new MessageChannel();
  const posted: ToPage[] = [];
  const engine = new Engine({ url: "ws://127.0.0.1:9/", token: "t", offline: true, post: (m) => (posted.push(m), channel.port1.postMessage(m)) });
  channel.port1.onmessage = (e: MessageEvent) => engine.handle(e.data as ToWorker);
  const pill = new Pill(channel.port2 as unknown as Port);
  try {
    await engine.start();
    const rows = engine.copy.kind("thread");
    for (let n = 0; n < N; n++) {
      const r = thread(n);
      rows.set(r.id as string, r);
    }
    let latest: Picks | undefined;
    let woke = 0;
    const stop = pill.watchPicks(spec, fields, (p) => {
      woke++;
      latest = p;
    });
    await until(() => latest !== undefined && latest.keys.length === N, 5_000, "the first snapshot");
    assert.equal(Object.keys(latest!.picked).length, N, "whole the first time");

    const sentSince = (from: number): Value[] =>
      posted
        .slice(from)
        .flatMap((m) => (m.op === "values" ? m.values : []))
        .filter((v) => (v.value as { since?: unknown } | null)?.since === true);
    const touch = (...keys: string[]) => {
      const t = (engine as unknown as { touched: Set<string> }).touched;
      for (const k of keys) t.add(placeOf("thread", k));
      engine.flush();
    };

    // A reorder alone: the oldest becomes the latest, its state as it was.
    const oldest = thread(0).id as string;
    let from = posted.length;
    let before = woke;
    const pickedBefore = latest!.picked;
    rows.set(oldest, thread(0, { last_at: 99_999_999 }));
    touch(oldest);
    await until(() => woke > before, 5_000, "the reorder");
    let sent = sentSince(from);
    assert.equal(sent.length, 1, "one value for the reorder");
    let d = sent[0]!.value as PicksDelta;
    assert.equal(d.keys?.length, N, "the order is sent");
    assert.deepEqual(d.picked, {}, "no member's fields are sent again");
    assert.equal(d.gone, undefined);
    assert.equal(latest!.keys[0], oldest, "the page has the new order");
    assert.equal(latest!.picked, pickedBefore, "and keeps the members it held");

    // A member's picked field changes, in place: that member alone, no order.
    const mid = thread(5_000).id as string;
    from = posted.length;
    before = woke;
    rows.set(mid, thread(5_000, { state: "asleep", snoozed_until: 12_345 }));
    touch(mid);
    await until(() => woke > before, 5_000, "the snooze");
    sent = sentSince(from);
    d = sent[0]!.value as PicksDelta;
    assert.equal(d.keys, undefined, "the order did not move");
    assert.deepEqual(Object.keys(d.picked), [mid]);
    assert.deepEqual(latest!.picked[mid], { state: "asleep", snoozed_until: 12_345 });

    // A field the snapshot does not carry: nothing is sent.
    from = posted.length;
    rows.set(mid, { ...rows.get(mid)!, title: "Renamed" });
    touch(mid);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sentSince(from).length, 0, "a rename sends nothing");

    // One leaves: named, and gone from the page's copy.
    const leaving = thread(42).id as string;
    from = posted.length;
    before = woke;
    rows.delete(leaving);
    touch(leaving);
    await until(() => woke > before, 5_000, "the removal");
    d = sentSince(from)[0]!.value as PicksDelta;
    assert.deepEqual(d.gone, [leaving]);
    assert.deepEqual(d.picked, {});
    assert.equal(latest!.keys.length, N - 1);
    assert.equal(latest!.picked[leaving], undefined);

    // Folded, the page's copy is what a whole snapshot says now.
    const whole: Picks = { keys: [], picked: {} };
    const stopWhole = pill.watchPicks(spec, ["snoozed_until", "state"], (p) => Object.assign(whole, p));
    await until(() => whole.keys.length === N - 1, 5_000, "a whole snapshot");
    assert.deepEqual(latest!.keys, whole.keys);
    for (const k of whole.keys) assert.deepEqual(latest!.picked[k], whole.picked[k], k);
    stopWhole();
    stop();
  } finally {
    engine.stop();
    channel.port1.close();
    channel.port2.close();
  }
});

test("folding a delta: a reorder keeps the members, a change or a removal makes a new set", () => {
  const prev: Picks = { keys: ["a", "b", "c"], picked: { a: { s: 1 }, b: { s: 2 }, c: { s: 3 } } };
  const moved = foldPicks(prev, { since: true, keys: ["c", "a", "b"], picked: {} });
  assert.deepEqual(moved.keys, ["c", "a", "b"]);
  assert.equal(moved.picked, prev.picked);
  const changed = foldPicks(prev, { since: true, picked: { b: { s: 9 } }, gone: ["c"] });
  assert.deepEqual(changed, { keys: ["a", "b", "c"], picked: { a: { s: 1 }, b: { s: 9 } } });
  assert.deepEqual(prev.picked.b, { s: 2 }, "the snapshot held is not changed under the page");
});
