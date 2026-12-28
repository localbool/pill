// Pin to sidebar from where a file is seen (Sidebar Pages S4, Surface 5): a Deliverable Expanded, and a file in Files.
// A file in Files is no Deliverable until it is pinned: the hub registers it then (the same file answers the same
// Deliverable), so which Deliverable a machine's file is becomes known here only once it was pinned or opened as one.
// Each says what it did in a toast, in the locked words.

import { createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import { toast } from "../kit/Toast";
import { mimeOfName } from "../deliverables/fileTypes";
import { pinDeliverable, pinFile, pinView, pinWikiDoc, unpinDeliverable } from "./commands";
import { pinOf, wikiPinOf, type ViewRow } from "./model";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

export const pinnedWords = () => t("views.pinned.pinnedToSidebar");
export const unpinnedWords = () => t("views.pinned.unpinnedFromSidebar");

/** A machine's file, as Files names it: its machine and its path there. */
const fileKey = (node: string, path: string) => `${node}\u0001${path}`;
/** The Deliverables machine files were registered as, learned from each pin. */
const [known, setKnown] = createSignal<ReadonlyMap<string, string>>(new Map(), { ownedWrite: true });

/** Which Deliverable a machine's file is, when this device learned it. */
export function deliverableOfFile(node: string, path: string): string | null {
  return known().get(fileKey(node, path)) ?? null;
}

function learn(node: string, path: string, deliverable: string): void {
  const next = new Map(known());
  next.set(fileKey(node, path), deliverable);
  setKnown(next);
}

/** The pin of a machine's file on a sidebar, when its Deliverable is known and pinned there. */
export function filePin(views: readonly ViewRow[], node: string, path: string, project: string | null): ViewRow | null {
  const del = deliverableOfFile(node, path);
  return del ? pinOf(views, del, project) : null;
}

/** Pin a Deliverable, or unpin it: what the toast says is what happened. */
export async function toggleDeliverablePin(views: Accessor<readonly ViewRow[]>, deliverable: string, project: string | null, pinned: boolean): Promise<void> {
  if (pinned) {
    // A pin row hidden or suggested already is put back on the sidebar (the hub keeps one per sidebar).
    const row = pinOf(views(), deliverable, project);
    const done = row && row.status !== "pinned" ? await pinView(row.id) : await pinDeliverable(deliverable, project);
    toast(done.ok ? pinnedWords() : done.why);
    return;
  }
  const pin = pinOf(views(), deliverable, project);
  if (!pin) return void toast(unpinnedWords());
  const done = await unpinDeliverable(pin.id);
  toast(done.ok ? unpinnedWords() : done.why);
}

/** Pin a project's Wiki doc to its project's sidebar, or unpin it: what the toast says is what happened. Never `wiki.pin`. */
export async function toggleWikiPin(views: Accessor<readonly ViewRow[]>, wikiPage: string, project: string, pinned: boolean): Promise<void> {
  const row = wikiPinOf(views(), wikiPage, project);
  if (pinned) {
    // A pin row hidden or suggested already is put back on the sidebar (the hub keeps one per doc).
    const done = row && row.status !== "pinned" ? await pinView(row.id) : await pinWikiDoc(wikiPage, project);
    toast(done.ok ? pinnedWords() : done.why);
    return;
  }
  // No pin row here (another device unpinned it first): nothing was done, so nothing is said.
  if (!row) return;
  const done = await unpinDeliverable(row.id);
  toast(done.ok ? unpinnedWords() : done.why);
}

/** Unpin by the pin's own row: the Deliverable and its file stay as they are. */
export async function unpinRow(pin: Pick<ViewRow, "id">): Promise<void> {
  const done = await unpinDeliverable(pin.id);
  toast(done.ok ? unpinnedWords() : done.why);
}

/** A machine's file pinned to a sidebar from Files (Home's, as files belong to no project), or unpinned. */
export async function toggleFilePin(views: Accessor<readonly ViewRow[]>, file: { node: string; path: string; name: string }, project: string | null, pinned: boolean): Promise<void> {
  if (!pinned) {
    const pin = filePin(views(), file.node, file.path, project);
    if (pin) return unpinRow(pin);
    return void toast(unpinnedWords());
  }
  const done = await pinFile({ ...file, media_type: mimeOfName(file.name) }, project);
  if (done.ok && done.deliverable) learn(file.node, file.path, done.deliverable);
  toast(done.ok ? pinnedWords() : done.why);
}
