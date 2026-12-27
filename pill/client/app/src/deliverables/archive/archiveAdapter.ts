// A zip or a tar (`kind: "archive"`): what is in it, listed, and any file of it shown by the viewer the app has for one.
// Drawn only where the hub offers it (`offered.ts`): anywhere else an archive is the fallback card's, as before.

import { lazy } from "solid-js";
import type { DeliverableAdapter, DeliverableCapabilities } from "../adapterContract";
import { archiveFormatOf } from "./formats";
import { archivesOffered } from "./offered";

/** Read alone, its notes on the archive as a whole; Find in file is its list's filter. */
const CAPABILITIES: DeliverableCapabilities = { view: true, annotate: true, edit: false, search: true, outline: false, compare: false, selectors: ["whole"] };

export const archiveAdapter: DeliverableAdapter = {
  id: "builtin.archive",
  kind: "archive",
  canHandle: (mime, ext) => archivesOffered() && archiveFormatOf(mime, ext) !== null,
  capabilities: () => CAPABILITIES,
  Component: lazy(() => import("./ArchiveView")),
};
