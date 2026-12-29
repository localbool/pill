// The workspace's own short lists (its roles, harnesses, accounts, compartments and machines), watched once for every
// thread pane, composer and picker that reads them. Each used to watch its own, every row of them, and start again with
// every thread opened. The first to ask starts the watch, the rest share it, and it stops a while after the last one
// goes: a move from one screen to the next keeps it, and the next pane draws with the rows already in hand.

import { createRoot, onCleanup, runWithOwner } from "solid-js";
import type { Accessor } from "solid-js";
import type { ListSpec, Row } from "@pill/sync";
import { onHubSwitch } from "../shell/hubSwitch";
import { engine, status, useRowsIn } from "../sync";

export const SHARED_SPECS = {
  role: { kind: "role", order: [{ field: "name" }] },
  harness: { kind: "harness", order: [{ field: "name" }] },
  account: { kind: "account" },
  compartment: { kind: "compartment" },
  node: { kind: "node" },
} satisfies Record<string, ListSpec>;

export type SharedKind = keyof typeof SHARED_SPECS;

export interface SharedRows {
  rows: Accessor<Row[]>;
  /** The copy has caught up and every row is in: as `useRowsLoaded` says it. */
  loaded: Accessor<boolean>;
  /** Every row is in, from a copy kept from before too: true with no network, as `useRowsIn` says it. Not for
   *  `compartment`, which is no core row: such a copy may hold only some. */
  whole: Accessor<boolean>;
}

/** How long a watch outlives the last screen that read it. */
export const SHARED_GRACE_MS = 10_000;

interface Kept {
  data: SharedRows;
  users: number;
  /** The engine it watches: a watch of one that was replaced is never handed on. */
  of: unknown;
  timer?: ReturnType<typeof setTimeout>;
  dispose: () => void;
}

const shared = new Map<SharedKind, Kept>();

/** One watch of `kind`, and both ways a reader asks whether it is all there. */
function read(kind: SharedKind): SharedRows {
  const { rows, loaded: whole } = useRowsIn(kind, () => SHARED_SPECS[kind]);
  return { rows, whole, loaded: () => !!status()?.caughtUp && whole() };
}

/** The rows of `kind`, from the one watch every caller shares: let go of with the owner that asked. */
export function useSharedRows(kind: SharedKind): SharedRows {
  const of = engine();
  let kept = shared.get(kind);
  if (!kept || kept.of !== of) {
    // Detached: made inside the first reader, it would go with that reader while the others still read it.
    const made = runWithOwner(null, () => createRoot((dispose) => ({ data: read(kind), dispose })))!;
    kept = { ...made, users: 0, of };
    const old = shared.get(kind);
    shared.set(kind, kept);
    // The replaced engine's watch: its readers let it go themselves, or it goes now.
    if (old && old.users === 0) (clearTimeout(old.timer), old.dispose());
  }
  const k = kept;
  k.users++;
  clearTimeout(k.timer);
  onCleanup(() => {
    if (--k.users > 0) return;
    clearTimeout(k.timer);
    k.timer = setTimeout(() => {
      if (k.users > 0) return;
      if (shared.get(kind) === k) shared.delete(kind);
      k.dispose();
    }, SHARED_GRACE_MS);
    // Node's (the tests'): a watch waiting to go never keeps the process up.
    (k.timer as { unref?: () => void }).unref?.();
  });
  return k.data;
}

// Another hub, or a sign-out: a watch nobody reads now goes at once, its rows with it, not a while later.
onHubSwitch(() => {
  for (const [kind, k] of shared) {
    if (k.users > 0) continue;
    clearTimeout(k.timer);
    shared.delete(kind);
    k.dispose();
  }
});

/** The watches held and how many read each: for the tests. */
export const sharedRowsHeld = (): Record<string, number> => Object.fromEntries([...shared].map(([kind, k]) => [kind, k.users]));
