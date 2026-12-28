// Two things said of one, side by side ("Ask, Ship it?"), with the comma of the app's language.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";

export const pair = (a: string, b: string): string => t("threadBoot.note.pair", { a, b });
