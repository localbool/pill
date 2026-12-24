// How far a project's outcomes list in the sidebar was opened (Show more, the done fold, its own Show more), held
// outside the list: the list is drawn anew whenever the project's row leaves the sidebar for a moment (it is read
// again), and what the member opened stays open through that. Only another project starts it again at a page.

import { createSignal, untrack } from "solid-js";
import type { Accessor } from "solid-js";

/** Outcomes the list shows at first, and its done fold. */
export const OUTCOME_PAGE = 8;
/** How many more each Show more adds. */
export const OUTCOME_STEP = 20;

type Folds = { project: string; limit: number; doneLimit: number; showDone: boolean };
const held: Folds = { project: "", limit: OUTCOME_PAGE, doneLimit: OUTCOME_PAGE, showDone: false };

/** The held folds of `project`: as left, or at a page when another project's were held last. */
function foldsFor(project: string): Folds {
  if (held.project !== project) Object.assign(held, { project, limit: OUTCOME_PAGE, doneLimit: OUTCOME_PAGE, showDone: false });
  return held;
}

/** A count held for `key`: starts from the held value and writes every change back to it. */
function heldCount(key: "limit" | "doneLimit", project: () => string): [Accessor<number>, (v: number | ((was: number) => number)) => void] {
  const [get, set] = createSignal<number>(foldsFor(project())[key]);
  return [
    get,
    (v) => {
      const next = typeof v === "function" ? v(untrack(get)) : v;
      foldsFor(untrack(project))[key] = next;
      set(next);
    },
  ];
}

/** Whether the done fold is open, held the same way. */
function heldOpen(project: () => string): [Accessor<boolean>, (v: boolean | ((was: boolean) => boolean)) => void] {
  const [get, set] = createSignal<boolean>(foldsFor(project()).showDone);
  return [
    get,
    (v) => {
      const next = typeof v === "function" ? v(untrack(get)) : v;
      foldsFor(untrack(project)).showDone = next;
      set(next);
    },
  ];
}

/** The outcomes list's folds for the project shown, held across the list being drawn anew. */
export function heldFolds(project: () => string) {
  const [limit, setLimit] = heldCount("limit", project);
  const [doneLimit, setDoneLimit] = heldCount("doneLimit", project);
  const [showDone, setShowDone] = heldOpen(project);
  return { limit, setLimit, doneLimit, setDoneLimit, showDone, setShowDone };
}
