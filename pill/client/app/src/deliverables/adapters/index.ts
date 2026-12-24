// The built-in non-Office deliverable adapters (DL-2B2), each meeting the locked `DeliverableAdapter` contract
// (`types.ts`) by shape: DL-2B1's surface registers them all with one import of `BUILTIN_MEDIA_ADAPTERS`. Their order
// is the order a registry tries them; no two claim the same file (`routing.ts`, `kindFor`).

import type { DeliverableAdapter } from "./types";
import { pdfAdapter } from "./PdfAdapter";
import { imageAdapter } from "./ImageAdapter";
import { audioAdapter, videoAdapter } from "./MediaAdapter";
import { model3dAdapter } from "./Model3dAdapter";
import { dataGridAdapter } from "./DataGridAdapter";
import { codeAdapter, diffAdapter, htmlAdapter, markdownAdapter } from "./CodeAndDocsAdapter";
import "./adapters.css";

export { pdfAdapter, imageAdapter, audioAdapter, videoAdapter, model3dAdapter, dataGridAdapter, codeAdapter, markdownAdapter, diffAdapter, htmlAdapter };

/** All ten, most specific first (code, the broadest, last). */
export const BUILTIN_MEDIA_ADAPTERS: readonly DeliverableAdapter[] = Object.freeze([
  pdfAdapter,
  imageAdapter,
  audioAdapter,
  videoAdapter,
  model3dAdapter,
  dataGridAdapter,
  markdownAdapter,
  diffAdapter,
  htmlAdapter,
  codeAdapter,
]);

export type * from "./types";
export { kindFor, capabilitiesFor, extOf } from "./routing";
export { checkSelector } from "./selectors";
