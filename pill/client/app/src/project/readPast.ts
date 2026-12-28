// What the project's page's "Load more" reads past: of the owed tasks it holds, not those that came by Other's pages
// alone, which may stand behind every outcome's task in the project's own order. Counted, they would have one press read
// page after page to reach them.

import { createMemo, type Accessor } from "solid-js";

/** The ids a project's own pages gave, and Other's, on every line since its page opened. */
interface Gave {
  project: string;
  own: ReadonlySet<string>;
  others: ReadonlySet<string>;
}

/** `ids` with those `got` added: the same set back when it has them all. */
function plus(ids: ReadonlySet<string>, got: readonly string[]): ReadonlySet<string> {
  return got.every((id) => ids.has(id)) ? ids : new Set([...ids, ...got]);
}

/**
 * How many of the tasks held (`owed`, their ids) a press reads past. `own` and `others`: the ids the project's pages and
 * Other's have given on this line. Kept across a reconnect, which starts both lists again (`relink` in `paging.ts`) while
 * the device still holds what they brought. The first press after one reads on past the project's own tasks read before
 * it (a page of those adds nothing), never as far as Other's; each one after, a page.
 */
export function useReadPast(project: Accessor<string>, owed: Accessor<readonly string[]>, own: Accessor<readonly string[]>, others: Accessor<readonly string[]>): Accessor<number> {
  const gave = createMemo<Gave>((prev) => {
    const kept = prev && prev.project === project() ? prev : { project: project(), own: new Set<string>(), others: new Set<string>() };
    const next = { project: kept.project, own: plus(kept.own, own()), others: plus(kept.others, others()) };
    return prev && next.own === prev.own && next.others === prev.others ? prev : next;
  });
  return () => {
    const g = gave();
    return owed().filter((id) => g.own.has(id) || !g.others.has(id)).length;
  };
}
