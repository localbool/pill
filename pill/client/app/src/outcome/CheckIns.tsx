// An outcome's check-ins (UNIFIED_SPEC 7.10, Task 5): one fold at the foot of its list, after "Closed", in place of
// the "Hive activity" section it had. The same rows: the project's hidden Hive workers, its newest 60
// (`hiveActivitySpec`), narrowed to this outcome, its parts and their tasks (`workersForOutcome`); on a working set the
// hub's pages of them are read on their own as the page opens: this outcome's own (one page, then Load more) on a hub
// that scopes pages (`threads_page_scopes`), else the project's newest (`RELINK_PAGES`). Absent when there are none,
// closed until opened. A row has the title, then what it was for and when it last moved, and its state word
// ("Failed" alone in the fault colour); five rows, then "Show N more"; then "All Agent Activity", which opens the
// project's Agent discussions. A row opens the check-in's thread to read, and opening never lists it in the sidebar.

import { For, Show, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row as Rec } from "@pill/sync";
import { Btn, Fold, List, Row } from "../kit";
import { ago, folded, showMore } from "../kit/say";
import { go, phone } from "../route";
import { isOutcomeId } from "../ids";
import { status, useList, usePage, useRowsOf } from "../sync";
import { PAGE_LIMIT, RELINK_PAGES, loadMoreLabel } from "../paging";
import { str } from "../ui";
import { HIVE_ACTIVITY_LIMIT, agentTitle, checkInFor, checkInsSummary, heldWorkerKeys, hiveActivityPageQuery, hiveActivitySpec, newestFirst, runningCount, statusLabel, stickyHeld, stickyWorkerIds, workerAt, workerStatus } from "../thread/hive-activity";
import type { StickyIds } from "../thread/hive-activity";
import { agoInLine } from "./past";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/outcomes";
import { joinFacts } from "../i18n/join";

/** Rows shown before "Show N more" (ruling 15). */
const SHOWN = 5;

/** The hub narrows a page of threads to the hidden check-ins (`threads_page_filters`). */
const narrows = () => status()?.threadsPageFilters === true;
/** The hub scopes a page of threads to an outcome (`threads_page_scopes`): a hub of S3c would answer it unscoped. */
const scopes = () => status()?.threadsPageScopes === true;

/**
 * The outcome the hub's pages are scoped to: an outcome's id the hub parses, on a hub that scopes pages; none for "Other"
 * (no outcome's id), a malformed id from a link (a frame the hub cannot parse drops the line), or an older hub.
 */
function useScopedOutcome(outcome?: () => string | null | undefined) {
  return createMemo(() => {
    const o = outcome?.();
    return isOutcomeId(o) && scopes() ? o : null;
  });
}

/** The pages of a project's hidden Hive workers a working set reads (`hiveActivityPageQuery`); none with no project. */
function useHiveWorkersPage(project: () => string | null | undefined, outcome?: () => string | null | undefined, held?: () => number) {
  const filters = createMemo(narrows);
  const scoped = useScopedOutcome(outcome);
  // Read on their own as the page opens (as Outcome.tsx reads its open items), so an outcome whose check-ins are older
  // than the project's newest still finds them, without a Load more drawn under an empty fold (S3c-FU P2-1): on a hub
  // that scopes pages, this outcome's first page alone (its total its own); else the project's newest `RELINK_PAGES`.
  return usePage(
    "threads",
    () => {
      const p = project();
      return p ? hiveActivityPageQuery(p, filters(), scoped()) : null;
    },
    {
      // Read as each page is subscribed (a new query when the scope changes), never tracked.
      get pages() {
        return untrack(scoped) ? 1 : RELINK_PAGES;
      },
      // The scoped rows already drawn (`stickyHeld`): counted from, and read past, by Load more.
      held: () => (scoped() ? (held?.() ?? 0) : 0),
    },
  );
}

/**
 * A project's hidden Hive workers, newest first (none while no project is given). On a working set they are read from
 * the hub's pages (a working set holds none at rest): as the page opens, `outcome`'s first page on a hub that scopes
 * pages, else the project's newest `RELINK_PAGES` pages; the next at each Load more. The project's list holds room for
 * the project's pages from the start (never 60, then 100, 150, 200 as each lands), and keeps it across a reconnect, whose
 * relink reads page 1 again alone when nothing grew; past them it grows with what was read. Every row a page gave is held
 * beside it (`heldWorkerKeys`), so newer check-ins of other outcomes never cut an outcome's own out of the list.
 */
export function useHiveWorkers(project: () => string | null | undefined, outcome?: () => string | null | undefined): (() => Rec[]) & { held: () => number } {
  const page = useHiveWorkersPage(project, outcome);
  const scoped = useScopedOutcome(outcome);
  const most = createMemo(() =>
    scoped() ? HIVE_ACTIVITY_LIMIT : Math.max(HIVE_ACTIVITY_LIMIT, page.active() ? RELINK_PAGES * PAGE_LIMIT : 0, page.state().loaded),
  );
  const listed = useList(() => {
    const p = project();
    return p ? hiveActivitySpec(p, most()) : null;
  });
  // The scoped pages' ids, kept across a reconnect (whose relink reads page 1 again alone, its ids none until it lands)
  // and across Load more's pages, until another project or outcome shows.
  const sticky = createMemo<StickyIds>((prev) => {
    const o = scoped();
    const p = project();
    return stickyWorkerIds(prev, o && p ? `${p}\u0001${o}` : "", page.state().ids);
  });
  // "Other" and an older hub: the project's list alone, as before.
  const keys = createMemo(() => (scoped() ? heldWorkerKeys(listed(), sticky().ids) : listed()), {
    equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
  });
  const rows = useRowsOf("thread", keys);
  // The scoped rows drawn, for the fold's Load more (0 for "Other" and an older hub, which count from what was read).
  const held = createMemo(() => (scoped() ? stickyHeld(sticky(), page.state().total) : 0));
  return Object.assign(() => newestFirst(rows()), { held });
}

function CheckInRow(props: { row: Rec; project: string; outcome: string }): JSX.Element {
  const title = () => agentTitle(props.row);
  const word = () => statusLabel(workerStatus(props.row));
  const second = () => {
    const when = agoInLine(ago(workerAt(props.row)));
    const what = checkInFor(props.row, props.outcome);
    return when ? joinFacts([what, when]) : what;
  };
  return (
    <Row
      name={title()}
      second={second()}
      trail={<span class={workerStatus(props.row) === "failed" ? "tkw tkbad" : "tkw"}>{word()}</span>}
      chevron={!phone()}
      label={t("outcomes.checkIns.open", { title: title(), second: second(), word: word() })}
      onClick={() => go({ project: props.project, screen: { kind: "thread", id: str(props.row.id) } })}
    />
  );
}

export function CheckIns(props: { project: string; outcome: string; rows: Rec[]; held?: number; open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  const [all, setAll] = createSignal(false);
  const cut = () => folded(props.rows.length, all(), SHOWN);
  let list: HTMLUListElement | undefined;
  const more = () => {
    const at = cut().shown;
    setAll(true);
    requestAnimationFrame(() => list?.children[at]?.querySelector<HTMLElement>("button, a[href]")?.focus());
  };
  const agents = () => go({ project: props.project, screen: { kind: "agent-discussions" } });
  // Older check-ins are on the hub (the same list `useHiveWorkers` reads, one request): offered once every row is shown,
  // with how many are left once this outcome's own pages are read (their total is this outcome's alone).
  const page = useHiveWorkersPage(
    () => props.project,
    () => props.outcome,
    () => props.held ?? 0,
  );
  const scoped = useScopedOutcome(() => props.outcome);
  // What the button shows (a count once this outcome's own pages say one), and its name: the words shown first, so a
  // person who says what they see reaches it (WCAG 2.5.3), then what it loads.
  const moreLabel = () => (page.state().loading ? t("outcomes.w.loading") : scoped() ? loadMoreLabel(page.state(), props.held ?? 0) : t("outcomes.w.loadMore"));
  const moreName = () => {
    const label = moreLabel();
    return !page.state().loading && !scoped() ? t("outcomes.checkIns.loadMore") : t("outcomes.checkIns.loadLabel", { label });
  };
  return (
    <Show when={props.rows.length > 0}>
      <Fold class="tkci" summary={checkInsSummary(props.rows.length, runningCount(props.rows))} open={props.open} onOpenChange={props.onOpenChange}>
        <ul class="u-list" aria-label={t("outcomes.checkIns.name")} ref={(el) => (list = el)}>
          <For each={props.rows.slice(0, cut().shown)} keyed={(r) => str(r.id)}>
            {(r) => (
              <li>
                <CheckInRow row={r()} project={props.project} outcome={props.outcome} />
              </li>
            )}
          </For>
        </ul>
        <Show when={cut().hidden > 0}>
          <Btn kind={phone() ? "" : "quiet"} wide={phone()} class="u-more tkm" aria-label={t("outcomes.checkIns.showMore", { more: showMore(cut().hidden) })} onClick={more}>
            {showMore(cut().hidden)}
          </Btn>
        </Show>
        <Show when={cut().hidden === 0 && page.hasMore()}>
          <button type="button" class="pgm" aria-label={moreName()} aria-busy={page.state().loading ? "true" : undefined} onClick={() => page.more()}>
            {moreLabel()}
          </button>
        </Show>
        <Show
          when={phone()}
          fallback={
            <Btn kind="quiet" class="u-more tkm" onClick={agents}>
              {t("outcomes.checkIns.all")}
            </Btn>
          }
        >
          <List>
            <li>
              <Row name={t("outcomes.checkIns.all")} chevron onClick={agents} />
            </li>
          </List>
        </Show>
      </Fold>
    </Show>
  );
}
