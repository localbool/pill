// How the open tasks of a project's outcomes stand (`figures.ts`), kept current: of the rows the device holds, and, on a
// working set, of what the hub says of each outcome's tasks. A page of one row says how many there are in all, so nothing
// else of them is brought to the device for a number. Read once a line, in the list's own order: the top settles first.

import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { lineReady, link, status, the, useRows, workingSetActive } from "../sync";
import { counted, figureOf, follow, heldBy, listsOf, readInOrder, rollUp } from "./figures";
import type { Count, Figure } from "./figures";
import { stand } from "./stand";

export interface Figures {
  /** An outcome's, one of `tops`. */
  of: (outcome: string) => Figure;
  /** The tasks held in no outcome. */
  loose: () => Figure;
  /** Every open task held, whatever it is in. */
  owed: Accessor<Row[]>;
}

/** `outcomes`: every one of the project's, parts and settled ones too. `tops`: those a figure is drawn for, as listed. */
export function useFigures(project: () => string, outcomes: Accessor<Row[]>, tops: () => string[]): Figures {
  const items = useRows("item", () => ({ kind: "item", where: { project: project() } }));
  const owed = createMemo(() => items().filter((i) => i.state === "open" || i.state === "later"));
  const tallies = createMemo(() => {
    const me = status()?.member ?? null;
    return rollUp(outcomes(), owed(), (i) => stand(i, me));
  });
  const lists = createMemo(() => listsOf(outcomes(), tops()));
  // The copy holds every open task: a hub that keeps no working set, once caught up with. Before that nothing says so.
  const whole = createMemo<boolean>((was) => !workingSetActive() && (!!was || !!status()?.caughtUp));
  const held = createMemo(() => heldBy(owed()));
  const [counts, setCounts] = createSignal<ReadonlyMap<string, Count>>(new Map(), { ownedWrite: true });
  createEffect(held, (h) => void setCounts((c) => follow(c, h)));

  let here = true;
  onCleanup(() => (here = false));
  /** The line each list was asked on: once a line, the last numbers standing until the new ones are in. */
  const asked = new Map<string, number>();
  createEffect(
    () => (lineReady() && workingSetActive() ? { line: link(), key: [...lists().values()].flat().join() } : null),
    (at, was) => {
      if (!at || (was && was.line === at.line && was.key === at.key)) return;
      const { line } = at;
      const p = untrack(project);
      const going = () => here && untrack(link) === line;
      void readInOrder(
        at.key.split(",").filter((list) => list && asked.get(list) !== line),
        async (outcome) => {
          // Asked meanwhile by a run started since, as the outcomes changed.
          if (asked.get(outcome) === line) return;
          asked.set(outcome, line);
          try {
            const page = await the().itemsPage({ project: p, outcome, limit: 1 });
            if (going()) setCounts((c) => follow(new Map(c).set(outcome, counted(page.total, page.rev, untrack(held).get(outcome))), untrack(held)));
          } catch (err) {
            if (asked.get(outcome) === line) asked.delete(outcome);
            throw err;
          }
        },
        going,
      );
    },
  );
  return {
    of: (outcome) => figureOf(tallies().get(outcome), lists().get(outcome) ?? [outcome], counts(), whole()),
    loose: () => figureOf(tallies().get(""), [], counts(), true),
    owed,
  };
}
