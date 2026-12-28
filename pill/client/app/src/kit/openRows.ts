// The rows an open picker shows: the catalogue as it was when it opened, so a row never moves under the pointer. One
// opened before the catalogue came (a fresh load, its chip already drawn from the saved model) has none yet: it takes
// the first rows that come, and keeps those. A catalogue made of several reads has some rows before it has them all: it
// is not taken until its screen says it is whole (`ready`). A whole one may still be this device's kept copy, read
// before the hub said what it offers: its rows show at once, and are taken once more, the last time, when it is
// `settled`. Its reads are only Solid's own, so the node tests run it with no page.

import { createEffect, createSignal, untrack } from "solid-js";
import type { Accessor } from "solid-js";

export interface OpenRows<R> {
  /** The rows kept for this open: none until the catalogue has some. */
  rows: Accessor<readonly R[]>;
  /** The picker opens: the catalogue's rows as they are now, or none while it is not whole. */
  take: () => void;
}

/**
 * Watched only while the picker is open and its rows are not yet the ones it keeps: with none, `ready`, then `settled`
 * and `now`; with some taken before it settled, `ready` and `settled` alone, so no change of the catalogue moves them
 * until it does. Rows once shown are never taken away for none.
 */
export function openRows<R>(open: Accessor<boolean>, now: () => readonly R[], ready: () => boolean = () => true, settled: () => boolean = () => true): OpenRows<R> {
  const [rows, setRows] = createSignal<readonly R[]>([]);
  // These rows are kept until it is opened again: some were taken, and the catalogue had settled.
  const [done, setDone] = createSignal(false);
  createEffect(
    () => {
      if (!open() || done()) return null;
      const some = rows().length > 0;
      if (!ready()) return null;
      const last = settled();
      return some && !last ? null : { come: now(), some, last };
    },
    (got) => {
      if (!got) return;
      if (got.come.length) setRows(got.come);
      if (got.last && (got.some || got.come.length)) setDone(true);
    },
  );
  const take = () =>
    untrack(() => {
      const come = ready() ? now() : [];
      setRows(come);
      setDone(come.length > 0 && settled());
    });
  return { rows, take };
}
