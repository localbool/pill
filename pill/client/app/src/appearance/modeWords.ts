// The mode's choices by name, in the language the app speaks. `theme.ts` has them in English, for the first screen.

import "../i18n/catalogs/en/appearance";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";
import { THEMES } from "../theme";
import type { Theme } from "../theme";

/** A mode by its name; one this build does not know is said as Dark, as it is drawn. */
export const modeWords = (mode: string): string =>
  mode === "light" ? t("fleet.palettes.light") : mode === "system" ? t("appearance.faces.system") : t("fleet.palettes.dark");
/** Every mode as a choice, in the order Appearance has them. */
export const modeChoices = (): Array<{ value: Theme; name: string }> => THEMES.map(([value]) => ({ value, name: modeWords(value) }));
