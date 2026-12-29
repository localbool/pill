// How long ago, as a sentence says it, from one of the app's short forms (`ui.tsx` `ago`, `shell/threadOrder.ts`
// `shortAgo`): English adds "ago" to either (`9 min ago`, `5m ago`); in Chinese `ago` is the whole phrase already
// (`9 分钟前`), and `shortAgo`, a length of time alone (`5 分钟`), is given its 前. Pure.

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";
import "../i18n/catalogs/en/shell";

export function agoSaid(short: string): string {
  if (!short) return "";
  if (short === "now" || short === t("shell.ago.now")) return t("project.source.justNow");
  return short.endsWith("前") ? short : t("project.source.ago", { time: short });
}

/** The same after a verb that says it is past (`Synced 5m`): English as short as it came, Chinese whole (`同步于 5 分钟前`). */
export const agoTight = (short: string): string => (localeNow() === "en" ? short : agoSaid(short));
