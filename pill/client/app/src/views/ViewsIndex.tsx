// All views (Sidebar Pages S4, Surface 2), at `#/views` (Home's) and `#/p/<project>/views`: every View, pinned
// Deliverable and pinned Wiki doc of one sidebar as a flat ledger, in three groups (on the sidebar in its order, hidden, suggested by an
// agent), each row opening it, with its actions in its own menu. New view opens an unsent brief, never a send.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Page } from "../kit/Page";
import { Btn, IconBtn } from "../kit/Button";
import { Menu, type MenuLine } from "../kit/Menu";
import { Confirm } from "../kit/Sheet";
import { Empty, Skeleton } from "../kit/States";
import { toast } from "../kit/Toast";
import { copyText } from "../clipboard";
import { useModel } from "../model";
import { back, discussBrief, hashOf, phone } from "../route";
import { backTarget, liveNames, placeLabel } from "../shell/backLabel";
import { listBack } from "../shell/wideBack";
import { Ic, now, str } from "../ui";
import { ICON_NAMES } from "../sidebar-pages/icons";
import { ViewIcon } from "./SidebarSlot";
import { RenameSheet } from "./RenameSheet";
import { MoveSheet } from "./MoveSheet";
import { newViewBrief } from "./briefs";
import { deleteView, hideView, pinView, unpinDeliverable } from "./commands";
import type { Done } from "./commands";
import { openView, useViewsLoaded, useWikiDocState, useWikiSlugs, viewPlace, wikiDocBlocksPin } from "./data";
import { takeUpdate, stockUpdateToast, useStockUpdates } from "./stockUpdates";
import { allIn, freshnessOf, iconOf, isPin, isWikiPin, kindWord, titleOf, wikiPinMenu, type ViewRow } from "./model";

const GROUPS: ReadonlyArray<{ status: ViewRow["status"]; title: string }> = [
  { status: "pinned", title: "Pinned" },
  { status: "archived", title: "Hidden" },
  { status: "draft", title: "Suggested" },
];

/**
 * Says a View command at once (OPT-1): `@pill/sync` draws it before the hub answers. A refusal turns the same toast to
 * a fault, in plain words, as the View goes back as it was.
 */
function said(done: Promise<Done>, text: string): void {
  const id = toast(text);
  void done.then((d) => {
    if (!d.ok) toast({ id, text: d.why, tone: "fault" });
  });
}

/** The bar's counts, each kind its own: `5 views, 3 deliverables, 2 wiki docs` (a pin is no View; the copy floor allows no mid-dot in words). */
export function countsOf(rows: readonly ViewRow[]): string {
  const views = rows.filter((v) => !isPin(v)).length;
  const docs = rows.filter((v) => isWikiPin(v)).length;
  const pins = rows.length - views - docs;
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : "");
  return [part(views, "view", "views"), part(pins, "deliverable", "deliverables"), part(docs, "wiki doc", "wiki docs")].filter(Boolean).join(", ");
}

// A finger's bar (an iPad held either way): New view is its plus, a 44px glyph with no face, so the bar's edge stays
// clear (a filled 44px button there runs flush to the window's top).
const COARSE = typeof window !== "undefined" ? window.matchMedia("(pointer: coarse)") : null;
const [coarse, setCoarse] = createSignal(!!COARSE?.matches);
COARSE?.addEventListener("change", () => setCoarse(!!COARSE?.matches));

export function ViewsIndex(props: { project: string | null }): JSX.Element {
  const m = useModel();
  const { views, loaded } = useViewsLoaded();
  const rows = createMemo(() => allIn(views(), props.project));
  // The built-in Views here with a newer version to take.
  const updates = useStockUpdates(rows);
  // A pinned Wiki doc opens its doc in the Wiki, at the doc's live slug.
  const slugs = useWikiSlugs(() => props.project);
  // A doc is put back on the sidebar only once known live (#36990): never while its project's docs are still being read.
  const docs = useWikiDocState(() => props.project);
  const open = (v: ViewRow) => openView(v, slugs());
  const projectName = () => (props.project ? str(m.projects().find((p) => p.id === props.project)?.name) || null : null);
  const [sheet, setSheet] = createSignal<{ kind: "rename" | "move" | "delete"; view: ViewRow } | null>(null);
  const newView = () => discussBrief(newViewBrief(props.project, projectName()));

  const items = (v: ViewRow): MenuLine[] => (isWikiPin(v) ? wikiItems(v) : viewItems(v));
  // A pinned Wiki doc: opened, put back when hidden or suggested, and unpinned. Never renamed into a View, moved off
  // its project's sidebar or deleted as one: the doc is the Wiki's.
  const WIKI_ITEM: Record<ReturnType<typeof wikiPinMenu>[number], MenuLine> = {
    open: { value: "open", label: "Open", icon: "i-open" },
    pin: { value: "pin", label: "Pin to sidebar", icon: "i-pin" },
    unpin: { value: "unpin", label: "Unpin from sidebar", danger: true },
    remove: { value: "unpin", label: "Remove", danger: true },
  };
  const wikiItems = (v: ViewRow): MenuLine[] => {
    const acts = wikiPinMenu(v, wikiDocBlocksPin(docs(), v.wiki_page));
    return acts.flatMap((a) => (a === "unpin" || a === "remove" ? ["-" as const, WIKI_ITEM[a]] : [WIKI_ITEM[a]]));
  };
  const viewItems = (v: ViewRow): MenuLine[] => [
    { value: "open", label: "Open", icon: "i-open" },
    ...(updates(v) ? [{ value: "update", label: `Update to ${updates(v)!.to}`, icon: "i-up" }] : []),
    v.status === "pinned" ? { value: "hide", label: "Hide from sidebar", icon: "i-minus" } : { value: "pin", label: "Pin to sidebar", icon: "i-pin" },
    { value: "rename", label: "Rename", icon: "i-words" },
    { value: "move", label: "Move to…", icon: "i-swap" },
    { value: "copy", label: "Copy link", icon: "i-link" },
    "-",
    // A pin row on the sidebar is unpinned; one hidden or only suggested is removed (never the Deliverable itself).
    v.deliverable ? { value: "unpin", label: v.status === "pinned" ? "Unpin from sidebar" : "Remove", danger: true } : { value: "delete", label: "Delete view", danger: true },
  ];
  const onItem = async (v: ViewRow, value: string) => {
    if (value === "open") return open(v);
    if (value === "update") {
      const to = updates(v);
      if (!to) return;
      return void toast(stockUpdateToast(to, await takeUpdate(to)));
    }
    if (value === "rename" || value === "move" || value === "delete") return setSheet({ kind: value, view: v });
    if (value === "copy") {
      const url = `${location.origin}${location.pathname}${location.search}${hashOf(viewPlace(v))}`;
      return toast((await copyText(url)) ? "Link copied" : "Copying did not work. Select it and copy by hand.");
    }
    if (value === "pin") return said(pinView(v.id), "Pinned to sidebar");
    if (value === "hide") return said(hideView(v.id), "Hidden from sidebar");
    if (value === "unpin") return said(unpinDeliverable(v.id), v.status === "pinned" ? "Unpinned from sidebar" : "Removed");
  };
  const remove = () => {
    const s = sheet();
    if (!s) return;
    setSheet(null);
    said(deleteView(s.view.id), "View deleted");
  };

  return (
    <div class="main vw-host">
    <Page
      class="vw-index"
      layout="wide"
      title="Views"
      // On a phone Home's is a root (More opens it), a project's is pushed from its list. On a desktop or an iPad Back
      // shows only with the sidebar folded.
      back={phone() && !props.project ? undefined : () => back()}
      deskBack={listBack()}
      backLabel={placeLabel(backTarget() ?? { project: null, screen: { kind: "none" } }, liveNames)}
      // With no View yet the empty state holds New view: one way in, never two.
      tools={
        <Show when={rows().length}>
          {/* A phone's pushed bar keeps its title centred: New view is its plus there, named for a screen reader. */}
          <Show when={!phone() && !coarse()} fallback={<IconBtn icon="i-plus" label="New view" onClick={newView} />}>
            <Btn icon="i-plus" onClick={newView}>
              New view
            </Btn>
          </Show>
        </Show>
      }
    >
      <Show when={loaded() || rows().length} fallback={<Skeleton lines={5} />}>
        <Show
          when={rows().length}
          fallback={
            <Empty
              icon="i-layers"
              title="No views yet"
              text="Ask an agent for a tracker or a dashboard, or pin a Deliverable or a Wiki doc from its More menu."
              actions={
                <Btn kind="pri" icon="i-plus" onClick={newView}>
                  New view
                </Btn>
              }
            />
          }
        >
          <For each={GROUPS}>
            {(g) => (
              <Show when={rows().some((v) => v.status === g.status)}>
                <section class="u-sec vw-group" aria-labelledby={`vw-g-${g.status}`}>
                  <h2 id={`vw-g-${g.status}`}>{g.title}</h2>
                  <ul class="u-list vw-ledger">
                    <For each={rows().filter((v) => v.status === g.status)} keyed={(v) => v.id}>
                      {(v) => (
                        <li class="vw-lrow vw-irow">
                          <button type="button" class="vw-open" onClick={() => open(v())}>
                            <span class="vw-lead" aria-hidden="true">
                              <ViewIcon name={iconOf(v(), ICON_NAMES)} />
                            </span>
                            <span class="vw-lt">
                              <span class="vw-ln">{titleOf(v())}</span>
                              <span class="vw-ls">
                                <span class="vw-kind">{kindWord(v())}</span>
                                <Show when={!isPin(v()) && v().updated_at}>
                                  <span class="vw-when">{freshnessOf(v().updated_at, now())}</span>
                                </Show>
                              </span>
                            </span>
                            <Show when={updates(v())}>
                              {/* A phone's row has no room for more: an older date beside it would take a second line. */}
                              <span class="u-chip vw-up">{phone() ? "Update" : "Update available"}</span>
                            </Show>
                          </button>
                          <span class="vw-le">
                            <Menu label={`Actions for ${titleOf(v())}`} trigger={<Ic i="i-more" class="u-ic" />} items={items(v())} onSelect={(value) => void onItem(v(), value)} align="end" />
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </section>
              </Show>
            )}
          </For>
        </Show>
      </Show>
      <Show when={sheet()?.kind === "rename" ? sheet()!.view : null} keyed>
        {(view) => <RenameSheet open view={view} onClose={() => setSheet(null)} />}
      </Show>
      <Show when={sheet()?.kind === "move" ? sheet()!.view : null} keyed>
        {(view) => <MoveSheet open view={view} onClose={() => setSheet(null)} />}
      </Show>
      <Confirm
        open={sheet()?.kind === "delete"}
        title="Delete this view?"
        lead="It leaves the sidebar for everyone who sees it, with its history and saved data."
        ok="Delete view"
        danger
        onOk={remove}
        onCancel={() => setSheet(null)}
      />
    </Page>
    </div>
  );
}
