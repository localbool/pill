// Which of Dark and Light the page's ground itself is, whatever the mode is called: a theme of the member's own may have
// a dark ground for its Light. What is drawn in one of two fixed inks (the pill.dev wordmark) goes by this, never by the
// mode. The measure is the one the page's own text is held to (`palettes.ts` `wholeCustom`): the mode's ink where it has
// 3:1 on the ground, else the other's. Pure: `theme.ts` says it on the root, as `data-ground`.

import type { Mode } from "../themeChoice";
import { contrast } from "./color";

/** `mode` where its own ink (black on Light, white on Dark) has 3:1 on `ground`; the other mode where it does not. */
export const groundTone = (mode: Mode, ground: string): Mode => (contrast(mode === "paper" ? "#000000" : "#FFFFFF", ground) >= 3 ? mode : mode === "paper" ? "ink" : "paper");
