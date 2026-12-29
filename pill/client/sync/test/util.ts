import assert from "node:assert/strict";

import type { Retention } from "../src/client.js";
import { collectionOf, cut, keyOf } from "../src/frames.js";
import type { Row } from "../src/frames.js";
import type { Engine } from "../src/engine.js";
import { until } from "./hub.js";
import type { StandIn } from "./hub.js";

/**
 * Waits until the client's copy is at the record's revision, then checks
 * it holds exactly the record's rows: none missing, none old, none too many.
 * Returns how many rows it compared.
 */
export async function assertEqualsRecord(hub: StandIn, engine: Engine, ms = 20_000): Promise<number> {
  let copy = await hub.ask("copy");
  await until(
    async () => {
      if (engine.copy.rev === copy.rev && !engine.copy.catching) return true;
      if (engine.copy.rev > copy.rev) copy = await hub.ask("copy");
      return false;
    },
    ms,
    `the copy reaching the record's revision ${copy.rev}`,
  );
  const expected = new Map<string, Row>();
  for (const collection of ["core", "open", "threads"]) {
    for (const { kind, row } of copy.rows[collection] as Array<{ kind: string; row: Row }>) {
      expected.set(`${kind}\u0001${keyOf(kind, row)}`, row);
    }
  }
  for (const [place, row] of expected) {
    const [kind, key] = place.split("\u0001") as [string, string];
    const mine = engine.copy.get(kind, key);
    assert.ok(mine, `the client lacks ${kind} ${key} at ${copy.rev}`);
    // A thread row held cut to what a list draws is the record's, cut.
    const expect = kind === "thread" && engine.copy.slim.has(key) ? cut(row) : row;
    assert.deepEqual(mine, expect, `the client has an old ${kind} ${key} at ${copy.rev}`);
  }
  for (const [kind, map] of engine.copy.rows) {
    if (!collectionOf(kind)) continue;
    for (const key of map.keys()) {
      assert.ok(expected.has(`${kind}\u0001${key}`), `the client still has ${kind} ${key} at ${copy.rev}; the record does not`);
    }
  }
  return expected.size;
}

/** What is let go of goes at once (`Grace`), as the tests of the letting go itself need: the engine's, and the page's. */
export const AT_ONCE = { ms: 0, most: 0 };
export const KEEP_NOTHING: Retention = { threads: AT_ONCE, lists: AT_ONCE, rows: AT_ONCE };

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * How many check-ins the hub has opened with a Hive in the record, all or a project's. The stand-in's `world` files
 * its items for Hive to place, so the record opens a hidden check-in with each Hive that has work to place, beside the
 * threads it was asked for. The copy holds those rows too, and a list of a project's threads lists them: the page,
 * not the copy, leaves them out. A check-in is a thread whose origin is hidden, as the record (`is_check_in`) and the
 * app (`hubCheckIn`) tell one; a thread merely named like one is a discussion, and counted as any other.
 */
export async function checkIns(hub: StandIn, project?: string, states?: string[]): Promise<number> {
  const copy = await hub.ask("copy");
  return (copy.rows.threads as Array<{ kind: string; row: Row }>).filter(({ kind, row }) => {
    if (kind !== "thread" || (project !== undefined && row.project !== project)) return false;
    if (states && !states.includes(row.state as string)) return false;
    return ((row.origin ?? {}) as Row).hidden === true;
  }).length;
}
