// How long ago, as a sentence says it, from the app's short form (`ui.tsx` `ago`, `shell/threadOrder.ts` `shortAgo`):
// English adds "ago" to it (`9 min ago`); in Chinese the short form is the whole phrase already. Pure.

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";

export function agoSaid(short: string): string {
  if (!short) return "";
  if (short === "now") return t("project.source.justNow");
  return localeNow() === "en" ? t("project.source.ago", { time: short }) : short;
}
