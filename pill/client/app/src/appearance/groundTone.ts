// Which of Dark and Light the page's ground itself is, whatever the mode is called: a theme of the member's own may have
// a dark ground for its Light. What is made for one of the two (the pill.dev wordmark's two drawings, the toasts' deck)
// goes by this, never by the mode. It is `toneOf`, the measure the page's own colors go by (`palettes.ts` `wholeCustom`),
// in the page's names for the two. Pure: `theme.ts` says it on the root, as `data-ground`.

import type { Mode } from "../themeChoice";
import { toneOf } from "./color";

/** `mode` where its own ink has 3:1 on `ground`; the other mode where it does not. */
export const groundTone = (mode: Mode, ground: string): Mode => (toneOf(ground, mode === "ink" ? "dark" : "light") === "dark" ? "ink" : "paper");
