// A settings list item's own page (an account, a connection, a git account, a channel), inside the system modal:
// the row in the list opens it, the modal's header names it and goes back. The tab it belongs to, the item's key
// there, and the name the header shows. Changing tab or closing the modal leaves it (Settings.tsx).

import { createEffect, createSignal } from "solid-js";

export interface Detail {
  tab: string;
  id: string;
  title: string;
}

const [detail, setDetail] = createSignal<Detail | null>(null, { ownedWrite: true });
export { detail };

export function openDetail(tab: string, id: string, title: string): void {
  setDetail({ tab, id, title });
}

export function closeDetail(): void {
  setDetail(null);
}

/**
 * An open item gone from its list (removed from another device, or a link to one that is not there) leaves its page,
 * back to the list. Only once the list has loaded: before that, not there yet is not gone.
 */
export function closeWhenGone(open: () => string | null | undefined, loaded: () => boolean, has: (id: string) => boolean): void {
  createEffect(
    () => {
      const id = open();
      return !!id && loaded() && !has(id);
    },
    (gone) => {
      if (gone) closeDetail();
    },
  );
}

/** The item open on this tab, if any: its key there. */
export const detailOn = (tab: string) => (): string | null => {
  const d = detail();
  return d && d.tab === tab ? d.id : null;
};
