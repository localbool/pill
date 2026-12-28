// The rows an open picker shows: the catalogue as it was when it opened, so a row never moves under the pointer. One
// opened before the catalogue came (a fresh load, its chip already drawn from the saved model) has none yet: it takes
// the first rows that come, and keeps those. A catalogue made of several reads has some rows before it has them all: it
// is not taken until its screen says it is whole (`ready`). Its reads are only Solid's own, so the node tests run it
// with no page.

import { createEffect, createSignal, untrack } from "solid-js";
import type { Accessor } from "solid-js";

export interface OpenRows<R> {
  /** The rows kept for this open: none until the catalogue has some. */
  rows: Accessor<readonly R[]>;
  /** The picker opens: the catalogue's rows as they are now, or none while it is not whole. */
  take: () => void;
}

/**
 * `ready` and `now` are watched only while the picker is open with no rows: never shut, nor once it has some. `now` is
 * not read until `ready`.
 */
export function openRows<R>(open: Accessor<boolean>, now: () => readonly R[], ready: () => boolean = () => true): OpenRows<R> {
  const [rows, setRows] = createSignal<readonly R[]>([]);
  createEffect(
    () => (open() && !rows().length && ready() ? now() : null),
    (come) => {
      if (come?.length) setRows(come);
    },
  );
  return { rows, take: () => setRows(untrack(() => (ready() ? now() : []))) };
}
