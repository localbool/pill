// Which of Dark and Light the page's ground itself is, whatever the mode is called: a theme of the member's own may have
// a dark ground for its Light. What is made for one of the two (the pill.dev wordmark's two drawings, the toasts' deck)
// goes by this, never by the mode. The mode's own drawing stays while its ink has 3:1 on the ground, as the page's own
// text does (`palettes.ts` `wholeCustom`); under that, the other's. Pure: `theme.ts` says it on the root, as `data-ground`.

import type { Mode } from "../themeChoice";
import { contrast } from "./color";
import type { Hex } from "./types";

/** The ink of each of the wordmark's drawings (design/pill-dev-lockup-on-light.svg, -on-dark.svg): neither pure black nor white. */
const INK: Readonly<Record<Mode, Hex>> = { paper: "#121311", ink: "#F4F4F1" };

/** `mode` where its own drawing has 3:1 on `ground`; the other mode where it does not. */
export const groundTone = (mode: Mode, ground: string): Mode => (contrast(INK[mode], ground) >= 3 ? mode : mode === "paper" ? "ink" : "paper");
