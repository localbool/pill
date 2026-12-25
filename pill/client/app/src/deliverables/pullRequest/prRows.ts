// What a pinned deliverable's own row says it is (NI-W2): its media type and its source, as the hub keeps them, read once
// a device (`deliverables.get`) and kept by id. An ask's pin declares a media type of its own, which nothing checks
// against the deliverable; a pull request's actions are drawn on what the row says (`isForgePullRequestRow`), never on
// what the pin declares. Reactive: undefined while it is read, null once the hub itself will not give it (no such
// deliverable, no access). A line that is down answers nothing: the row stays unread, however long, and is asked for
// again as the next line opens, so an ask opened away from its hub never falls back to buttons of its own.

import { createSignal, untrack } from "solid-js";
import { lineDown, link } from "../../sync";
import { getDeliverable } from "../hubBridge";
import type { PrRowFacts } from "./prTypes";

const [rows, setRows] = createSignal<Readonly<Record<string, PrRowFacts | null>>>({}, { ownedWrite: true });
/** What is kept as last written: a write to the signal shows only once it settles. */
let latest: Readonly<Record<string, PrRowFacts | null>> = {};
const asked = new Set<string>();
/** A read the hub refused is asked again, a few times, later each time; then it reads as no row. */
const TRIES = 4;

function keep(id: string, row: PrRowFacts | null): void {
  latest = { ...latest, [id]: row };
  setRows(latest);
}

function readRow(id: string, tried = 0): void {
  const line = untrack(link);
  getDeliverable(id).then(
    (d) => {
      const r = d?.deliverable;
      keep(id, r ? { media_type: r.media_type, source: r.source ? { kind: r.source.kind, ...("provider" in r.source ? { provider: r.source.provider } : {}) } : null } : null);
    },
    (e: unknown) => {
      if (!lineDown(e)) return tried + 1 < TRIES ? void setTimeout(() => readRow(id, tried + 1), 1500 * 2 ** tried) : keep(id, null);
      // Not an answer: left unread for the next line, or asked of the one that opened meanwhile.
      if (untrack(link) === line) asked.delete(id);
      else readRow(id);
    },
  );
}

/** A deliverable's row facts: undefined while read (its read started at the first ask), null for none. Reactive. */
export function pinRowOf(id: string): PrRowFacts | null | undefined {
  const r = rows()[id];
  if (r !== undefined || !id) return r;
  // Drawn on the line too: the next one that opens asks for a row the last one never answered.
  link();
  if (!asked.has(id)) {
    asked.add(id);
    queueMicrotask(() => readRow(id));
  }
  return undefined;
}
