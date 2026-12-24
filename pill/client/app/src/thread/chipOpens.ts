// What a composer's chips may be opening, by the keys the opens go by (`files/openKey.ts`): a chip taken off, or the
// field closing, stops its own open, so Review never pops up for a file no longer in the field. A chip whose file is
// still held under another id (its upload done, the chip now under the hub's id) still stands for the same open.

import { openKey } from "../files/openKey";

/** What is read of a chip. */
export interface OpenChip {
  type: string;
  value: string;
  data?: Record<string, unknown> | null;
}

const ATT_ID = /^att_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/**
 * The keys these chips are opened by, as `RichEditor`'s `openChip` opens them: an upload by its bytes here (`local`)
 * and, once the hub keeps it, by its id (a restored draft's chip has only that); a file a thread names by its path and
 * the machine its chip names.
 */
export function chipOpenKeys(chips: readonly OpenChip[], thread: string | null, local: (id: string) => Blob | undefined): Set<unknown> {
  const keys = new Set<unknown>();
  for (const c of chips) {
    if (c.type === "att") {
      const file = local(c.value);
      if (file) keys.add(file);
      if (ATT_ID.test(c.value)) keys.add(openKey.kept(c.value));
    } else if (c.type === "file") {
      const path = String(c.data?.path ?? "");
      const node = String(c.data?.node ?? "");
      if (path) keys.add(openKey.path(thread, path, node || undefined));
    }
  }
  return keys;
}

/** The keys `before`'s chips were opened by that `after`'s no longer are: what a change took off. */
export function goneOpenKeys(before: readonly OpenChip[], after: readonly OpenChip[], thread: string | null, local: (id: string) => Blob | undefined): unknown[] {
  const kept = chipOpenKeys(after, thread, local);
  return [...chipOpenKeys(before, thread, local)].filter((k) => !kept.has(k));
}
