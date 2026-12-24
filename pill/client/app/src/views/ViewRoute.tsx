// Where a View's address leads (Sidebar Pages S4): the View on its own screen, or the pinned Deliverable it names, or
// "View not found" once the device's copy is read and nothing on that sidebar has that slug. Keyed by the row, so a
// View renamed in place stays mounted and another View is a fresh mount. A pinned Wiki doc's address leads on to the
// doc in its project's Wiki, at the doc's live slug (the address it was opened at is replaced, so Back skips it), or
// to "View not found" when the doc is gone.

import { Match, Show, Switch, createEffect, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Skeleton } from "../kit/States";
import { go } from "../route";
import { useRow } from "../sync";
import { useViewsLoaded, wikiPinPlace } from "./data";
import { isWikiPin, viewAt, wikiPinSlug, type ViewRow } from "./model";
import { ViewMissing, ViewScreen } from "./ViewScreen";
import { PinnedDeliverableScreen } from "./PinnedDeliverableScreen";

export function ViewRoute(props: { project: string | null; slug: string }): JSX.Element {
  const { views, loaded } = useViewsLoaded();
  const found = createMemo(() => viewAt(views(), props.project, props.slug));
  // The row's id alone keys the screen: an update to the row (a new version, a rename) is the same screen.
  const id = createMemo(() => found()?.id ?? null);
  // The row the screen was made for, kept while that screen is still up: a row moved off this sidebar (another project,
  // Home) reads as none here a moment before the screen keyed on it goes, and nothing under it reads a View that is not.
  const view = createMemo<ViewRow>((was) => found() ?? (was as ViewRow));
  return (
    <Switch fallback={<ViewMissing project={props.project} />}>
      <Match when={id()}>
        <Show when={id()} keyed>
          {(_id) => (found()?.deliverable ? <PinnedDeliverableScreen view={view} /> : found() && isWikiPin(found()!) ? <WikiPinRoute view={view} /> : <ViewScreen view={view} />)}
        </Show>
      </Match>
      <Match when={!loaded()}>
        <Waiting />
      </Match>
    </Switch>
  );
}

function Waiting(): JSX.Element {
  return (
    <section class="main vw-host vw-wait">
      <Skeleton lines={6} />
    </section>
  );
}

/** A pinned Wiki doc's own address: on to the doc in the Wiki once its row is read, else "View not found". */
function WikiPinRoute(props: { view: () => ViewRow }): JSX.Element {
  const doc = useRow("wiki_page", () => props.view().wiki_page);
  const slug = createMemo(() => wikiPinSlug(doc(), props.view().project));
  createEffect(slug, (at) => {
    const project = props.view().project;
    if (at && project) go(wikiPinPlace(project, at), { replace: true });
  });
  return (
    <Show when={doc() !== undefined && !slug()} fallback={<Waiting />}>
      <ViewMissing project={props.view().project} />
    </Show>
  );
}
