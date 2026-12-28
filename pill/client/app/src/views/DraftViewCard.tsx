// A View or a pin an agent suggested in this thread (Sidebar Pages S4, Surface 6): a `draft` row stays off the sidebar
// until the member pins it, so the thread that made it shows it inline, once, with Open, Pin to sidebar and a quiet
// Dismiss (Hive #22269: hidden, as Hide from sidebar does, so it stays in All views and is never proposed again).
// A flat card: the View's stroke icon, its title, one quiet line, its buttons. Pinned, hidden or deleted, it is gone.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn } from "../kit/Button";
import { toast } from "../kit/Toast";
import { ICON_NAMES } from "../sidebar-pages/icons";
import { ViewIcon } from "./ViewIcon";
import { draftCanPin, draftWord, iconOf, offerOf, titleOf, type ViewOffer, type ViewRow } from "./model";
import { openView, useViews, useWikiDocState, useWikiSlugs, wikiDocBlocksPin } from "./data";
import { hideView, pinView } from "./commands";
import type { Done } from "./commands";
import { pinnedWords } from "./pins";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

/** The suggestions a thread made that are still suggestions, oldest first. */
export function draftsOf(views: readonly ViewRow[], thread: string): ViewRow[] {
  return views.filter((v) => v.status === "draft" && v.created_by_thread === thread).sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
}

/**
 * Says a suggestion pinned or dismissed at once (OPT-1): `@pill/sync` draws it before the hub answers. A refusal turns
 * the same toast to a fault, in plain words, as the card comes back (`back`).
 */
function said(done: Promise<Done>, text: string, back: () => void): void {
  const id = toast(text);
  void done.then((d) => {
    if (d.ok) return;
    back();
    toast({ id, text: d.why, tone: "fault" });
  });
}
/**
 * A suggested built-in View, offered (spec §4): its icon, its title and what it is, one structured signal line, and
 * Dismiss, Not now and Preview: two words and one capsule. Preview opens it on its own screen and never pins it,
 * connects or binds anything; Not now puts the card away on this screen; Dismiss hides it as Hide from sidebar does.
 * On a phone the three keep one row, under the words.
 */
function OfferCard(props: { view: ViewRow; offer: ViewOffer }): JSX.Element {
  let sent = false;
  const [later, setLater] = createSignal(false);
  const dismiss = () => {
    if (sent) return;
    sent = true;
    said(hideView(props.view.id), t("views.draft.dismissedItStaysInAllViews"), () => (sent = false));
  };
  const tid = () => `vwo-${props.view.id}`;
  return (
    <Show when={!later()}>
      <section class="vwo" data-view={props.view.id} aria-labelledby={tid()}>
        <span class="vwo-ic" aria-hidden="true">
          <ViewIcon name={iconOf(props.view, ICON_NAMES)} own={props.view.own} />
        </span>
        <span class="vwo-t">
          <span class="vwo-h">
            <span class="vwo-n" id={tid()}>
              {titleOf(props.view)}
            </span>
            <span class="vwo-k">{t("views.draft.builtInView")}</span>
          </span>
          <Show when={props.offer.signal}>
            <span class="vwo-s">{props.offer.signal}</span>
          </Show>
        </span>
        <span class="vwo-a">
          <button type="button" class="vwo-b vwo-q" onClick={dismiss}>
            {t("views.draft.dismiss")}
          </button>
          <button
            type="button"
            class="vwo-b vwo-sec"
            onClick={() => {
              setLater(true);
              toast(t("views.draft.notNowItStaysInAll"));
            }}
          >
            {t("views.draft.notNow")}
          </button>
          <button type="button" class="vwo-b vwo-pri" onClick={() => openView(props.view)}>
            {t("views.draft.preview")}
          </button>
        </span>
      </section>
    </Show>
  );
}

export function DraftViewCard(props: { view: ViewRow }): JSX.Element {
  // A built-in View's offer: its own presentation (`offerOf`: its registry lineage, and its note's signal line), kept
  // in step with the row as it syncs.
  // Its signal alone is followed, so a sync that changes nothing else never redraws the card (Not now holds).
  const signal = createMemo(() => offerOf(props.view)?.signal ?? null);
  return (
    <Show when={signal() !== null} fallback={<DraftCard view={props.view} />}>
      <OfferCard view={props.view} offer={{ get signal() { return signal() ?? ""; } }} />
    </Show>
  );
}

function DraftCard(props: { view: ViewRow }): JSX.Element {
  // Pinned or dismissed at once (OPT-1): the card leaves as the hub is told; a refusal brings it back and says why.
  let sent = false;
  const once = (run: () => void) => () => {
    if (sent) return;
    sent = true;
    run();
  };
  // A suggested Wiki doc pin reads its project's docs (the Wiki watch, no second subscription; none for a View): it opens
  // the doc at its live slug, and a doc is pinned only once known live (#36990): Pin to sidebar is hidden while its docs
  // are still being read, and for one archived or gone (`draftCanPin`). Dismiss and Open never wait.
  const docsOf = () => (props.view.wiki_page ? props.view.project : null);
  const slugs = useWikiSlugs(docsOf);
  const docs = useWikiDocState(docsOf);
  const canPin = () => draftCanPin(props.view, wikiDocBlocksPin(docs(), props.view.wiki_page));
  const pinNow = once(() => said(pinView(props.view.id), pinnedWords(), () => (sent = false)));
  const pin = () => {
    if (!canPin()) return;
    pinNow();
  };
  const dismiss = once(() => said(hideView(props.view.id), t("views.draft.dismissedItStaysInAllViews"), () => (sent = false)));
  const tid = () => `vwd-${props.view.id}`;
  return (
    <section class="vwd" data-view={props.view.id} aria-labelledby={tid()}>
      <span class="vwd-ic" aria-hidden="true">
        <ViewIcon name={iconOf(props.view, ICON_NAMES)} own={props.view.own} />
      </span>
      <span class="vwd-t">
        <span class="vwd-n one" id={tid()}>
          {titleOf(props.view)}
        </span>
        <span class="vwd-s">{draftWord(props.view)}</span>
      </span>
      <span class="vwd-a" data-no-pin={!canPin() ? "" : undefined}>
        <Btn kind="quiet" onClick={dismiss}>
          {t("views.draft.dismiss")}
        </Btn>
        <Btn kind="quiet" onClick={() => openView(props.view, slugs())}>
          {t("views.draft.open")}
        </Btn>
        <Show when={canPin()}>
          <Btn onClick={pin}>{t("views.draft.pinToSidebar")}</Btn>
        </Show>
      </span>
    </section>
  );
}

/** Every suggestion this thread made, at the end of its flow. */
export function DraftViewCards(props: { thread: string }): JSX.Element {
  const views = useViews();
  const drafts = createMemo(() => draftsOf(views(), props.thread));
  return (
    <Show when={drafts().length > 0}>
      <div class="vwd-list" aria-label={t("views.draft.suggestedViews")}>
        <For each={drafts()} keyed={(v) => v.id}>
          {(v) => <DraftViewCard view={v()} />}
        </For>
      </div>
    </Show>
  );
}
