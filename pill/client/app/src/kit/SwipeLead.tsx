// A row's leading actions, shown as it is swiped right on a touch screen (`kit/swipeRow.ts`): Pin or Unpin, then Unread
// or Read. Pin is the main one, drawn as one, and a long swipe right takes it (`pinLead`). Never drawn but on a row
// swiped right (swipe-row.css): a mouse's hover never shows it, and a keyboard reaches Pin in the row's own actions.
// Each press closes the row; Pin says so in a toast with Undo (`pinSaidToast`), Unread weighs the row as new until the
// thread is next read (`markThreadUnread`, seen.ts).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import { isMarkedUnread, markThreadUnread, readThread } from "../seen";
import { pinSaidToast } from "../shell/settle";
import { closeSwiped } from "./swipeRow";

export interface SwipeLeadProps {
  /** The thread the row is about. */
  thread: string;
  /** Its name as the row shows it, for the labels and the toast. */
  name: string;
  /** Pinned now: Unpin. Left out where the list keeps no pins: no Pin at all. */
  pinned?: boolean;
  /** Unread now (its weight in the list): Read; else Unread. Left out: whether the member marked it unread. */
  unread?: boolean;
  /** The thread's row, for the read mark (`readThread`) and the unread one. */
  row?: Row | null;
  /** Whether Read is offered for an unread thread: off, only Unread is (an Inbox item). */
  canRead?: boolean;
}

/** Pin or Unpin from a row's leading actions, said with Undo. */
export function pinLead(thread: string, pinned: boolean, name: string): void {
  pinSaidToast(thread, !pinned, name);
}

/** Whether the leading tray offers Read (the thread is unread, and Read is offered there) rather than Unread. */
function offersRead(p: Pick<SwipeLeadProps, "thread" | "unread" | "canRead">): boolean {
  return (p.unread ?? isMarkedUnread(p.thread)) && p.canRead !== false;
}

/** Unread or Read, as the tray offers it. */
function toggleRead(p: SwipeLeadProps): void {
  // Read: up to the row as it stands (no row here: only the unread mark is let go).
  if (offersRead(p)) readThread(p.thread, p.row ?? ({} as Row));
  else markThreadUnread(p.thread, p.row ?? undefined);
}

/** What a long swipe right does: the tray's first action (Pin or Unpin where the list keeps pins, else Unread or Read). */
export function swipeLeadFull(p: SwipeLeadProps): void {
  if (p.pinned !== undefined) return pinLead(p.thread, p.pinned, p.name);
  toggleRead(p);
}

/** The leading tray. */
export function SwipeLead(props: SwipeLeadProps): JSX.Element {
  const read = () => offersRead(props);
  return (
    <span class="sw-lead" data-sw-lead="">
      <Show when={props.pinned !== undefined}>
        <button
          type="button"
          class={props.pinned ? "ib swl-pin on" : "ib swl-pin"}
          aria-label={props.pinned ? t("common.kit.unpinName", { name: props.name }) : t("common.kit.pinName", { name: props.name })}
          title={props.pinned ? t("common.unpin") : t("common.pin")}
          onClick={(e) => {
            e.stopPropagation();
            closeSwiped();
            pinLead(props.thread, !!props.pinned, props.name);
          }}
        >
          <Ic i="i-pin" class="ic s" />
          <span class="ral" aria-hidden="true">
            {props.pinned ? t("common.unpin") : t("common.pin")}
          </span>
        </button>
      </Show>
      <button
        type="button"
        class={read() ? "ib swl-read" : "ib swl-unread"}
        aria-label={read() ? t("common.kit.markReadName", { name: props.name }) : t("common.kit.markUnreadName", { name: props.name })}
        title={read() ? t("common.kit.markRead") : t("common.kit.markUnread")}
        onClick={(e) => {
          e.stopPropagation();
          closeSwiped();
          toggleRead(props);
        }}
      >
        <Ic i={read() ? "i-eye" : "i-mail"} class="ic s" />
        <span class="ral" aria-hidden="true">
          {read() ? t("common.kit.read") : t("common.kit.unread")}
        </span>
      </button>
    </span>
  );
}
