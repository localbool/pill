// The Office adapter's registry entry: spreadsheets, documents and decks. Its view loads on first use.

import { lazy } from "solid-js";
import type { DeliverableAdapter } from "../adapterContract";
import { officeCapabilities, officeKindOf } from "./officeFormats";

export const officeAdapter: DeliverableAdapter = {
  id: "office",
  kind: "office",
  canHandle: (mime, ext) => officeKindOf(mime, ext) !== null,
  capabilities: officeCapabilities,
  Component: lazy(() => import("./OfficeView")),
};
