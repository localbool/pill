// A chip for an entity a message names: its icon and its live title, opening
// what it names on a press. One that does not resolve (unknown, or not the
// member's to see) is never a chip: its words stay as they were written. A
// task's chip says where it stands (Queued, In progress, Done...) and a
// running thread's turns its ring, both live; hovering any chip shows its card
// (`EntityHover`), so none carries the browser's own tooltip.

import { Show, createEffect, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { status, useRow } from "../sync";
import { Ic, str } from "../ui";
import { chipEntity, entityIcon, entityLeft, entityOf, leftUnasked, namedByRow, openEntity, refOwn, refSymbol, remoteOf, resolveIds, sawEntity, titleNow } from "./entities";
import { entityOfRow } from "./entities";
import { RefIcon } from "./RefMark";
import { rowKindOf } from "./entityIds";
import type { Entity, EntityKind } from "./entityIds";
import { chipLabel, chipState } from "./entityMeta";
import type { ChipState } from "./entityMeta";
import { viewRefOffered } from "./viewRef";
import { kindWord as wordOf } from "./kindWords";
import { fileIcon, fileKind } from "./fileIcon";
import type { NativeFileDrag, DragOut } from "../files/desktopNative";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";

/** A chip's first mark: the ring of something running now, else its state's icon, else its own (`id`, a View's) or its kind's. */
export function ChipLead(props: { kind: string; id?: string; state: ChipState | null }): JSX.Element {
  return (
    <Show when={props.state && props.state.look.icon === null} fallback={<RefIcon symbol={props.state?.look.icon ?? (props.id ? refSymbol(props.kind, props.id) : entityIcon(props.kind))} own={props.id ? refOwn(props.kind, props.id) : null} />}>
      <span class="run mv" aria-hidden="true">
        <i />
      </span>
    </Show>
  );
}

/** The kinds the device's own copy keeps rows of: their titles follow the row as it changes. */
const LOCAL: ReadonlySet<string> = new Set(["thread", "project", "outcome", "item", "ask", "page", "routine", "wiki", "notice", "view"]);

/**
 * `label`: what the message called it (a link's words), shown until its live title is known. `fallback`: what is
 * drawn while it does not resolve; a chip named by a link of the hub's (`sure`) is drawn either way.
 */
export function EntityChip(props: { kind: EntityKind | string; id: string; label?: string; sure?: boolean; fallback?: JSX.Element }): JSX.Element {
  // On a hub that takes no reference to a View, one is never a chip: nothing of it is read or asked for, whatever names it.
  const offered = () => props.kind !== "view" || viewRefOffered();
  const watched = useRow(rowKindOf(props.kind), () => (LOCAL.has(props.kind) && offered() ? props.id : null));
  // A row that says nothing a chip may (a contact's wiki doc) is as one the copy does not hold.
  const row = () => {
    const r = watched();
    return r && !namedByRow(props.kind, r) ? null : r;
  };
  // Asked of the hub when the copy has no row of it: when drawn (unless already known), and when its row leaves the copy
  // (an ask answered or withdrawn, the answer drawn ahead of the hub included; a task closed or dropped; a thread
  // removed, or out of the member's sight). Leaving, what the hub said before, or a read sent before, is no longer what
  // it is: forgotten, and asked again in one read, the last the copy held shown meanwhile. A task's or thread's card
  // takes the same answer, so its chip says how it ended (`entityLeft`).
  let prevId = "";
  let had = false;
  createEffect(
    // `gone`: the copy says it has no row (not just not answered yet). Read here, never in the effect below.
    () => {
      const r = row();
      return [props.id, r == null, r === null, offered()] as const;
    },
    ([id, none, gone, asks]) => {
      if (!asks) return;
      if (id !== prevId) {
        prevId = id;
        had = false;
      }
      if (!none) {
        had = true;
        return;
      }
      const detail = props.kind === "item" || props.kind === "thread";
      if (had) {
        had = false;
        void entityLeft(id, detail);
      } else if (gone && leftUnasked(id)) {
        // Drawn anew with its row already gone from the copy (the chip that saw it leave was drawn again first): asked
        // as if this one had seen it leave, once.
        void entityLeft(id, detail);
      } else if (entityOf(id) === undefined) void resolveIds([id]);
    },
  );
  // The copy's row, else (`chipEntity`) the hub's fresh answer, the last row the copy held, or the hub's newest word of
  // it, a card's or the resolver's, whichever was asked later: a newer `null` hides it for good, never a card's older
  // title past the resolver's minute. Worked out once per change, not once per read of it.
  const known = createMemo((): Entity | null | undefined => {
    if (!offered()) return null;
    const r = row();
    if (r) return sawEntity(entityOfRow(props.kind as EntityKind, r));
    return chipEntity(props.id);
  });
  const title = () => known()?.title || str(props.label) || titleNow(props.id) || wordOf(props.kind) || t("threadBoot.entity.reference");
  const shown = () => offered() && (!!known() || (!!props.sure && known() !== null) || (!!props.sure && !!props.label));
  const state = createMemo(() => chipState(props.kind, row(), row() ? null : remoteOf(props.id), status()?.member ?? null));
  const kindWord = () => (wordOf(props.kind) || t("threadBoot.entity.reference")).toLowerCase();
  return (
    <Show when={shown()} fallback={props.fallback ?? null}>
      <button
        type="button"
        class="ech"
        data-kind={props.kind}
        data-entity={props.id}
        data-state={state()?.key}
        aria-label={chipLabel(title(), kindWord(), state()?.labelled || state()?.key === "running" ? state()!.look.label : null)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void openEntity(props.kind, props.id);
        }}
      >
        <ChipLead kind={props.kind} id={props.id} state={state()} />
        <span class="echt">{title()}</span>
        <Show when={state()?.labelled}>
          <span class="echs">{state()!.look.label}</span>
        </Show>
      </button>
    </Show>
  );
}

/**
 * A chip for an uploaded file, or a file on a node: an icon for what it is (by `mime`, else its name), its name, its
 * path or kind said on hover. With `onOpen`, a press opens it. With `dragOut` (the desktop app, Wave N4), a mouse drag
 * of it carries the file out into Finder, Mail or the desktop; a press that does not move still opens it.
 */
export function FileChip(props: { name: string; title?: string; image?: boolean; mime?: string; onOpen?: () => void; dragOut?: { drag: NativeFileDrag; src: () => DragOut | null } }): JSX.Element {
  const staging = () => {
    const d = props.dragOut;
    const src = d?.src();
    return !!d && !!src && src.kind === "stage" && d.drag.staging() === src.key;
  };
  const kind = () => (props.image ? "picture" : fileKind(props.name, props.mime));
  const inner = (
    <>
      <Ic i={props.image ? "i-image" : fileIcon(props.name, props.mime)} class="ic s" />
      <span class="echt">{props.name}</span>
    </>
  );
  return (
    <Show
      when={props.onOpen}
      fallback={
        <span class="ech file" data-file={kind()} title={props.title ?? props.name}>
          {inner}
        </span>
      }
    >
      <button
        type="button"
        class="ech file"
        data-file={kind()}
        title={staging() ? t("thread.attach.preparing") : (props.title ?? props.name)}
        data-drag-out={props.dragOut?.drag.available ? "" : undefined}
        aria-busy={staging() ? "true" : undefined}
        onPointerDown={(e) => props.dragOut?.drag.down(e, props.dragOut.src())}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          props.onOpen?.();
        }}
      >
        {inner}
      </button>
    </Show>
  );
}
