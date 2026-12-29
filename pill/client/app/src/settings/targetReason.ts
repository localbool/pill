// Why a target takes no run now, in the app's language. The hub says it in English beside the target (`places.targets`
// `reason`: `proto/src/targets.rs` `node_blocked`, `hub/src/targets.rs`), so each is known by its words there. In English,
// and for one it does not know (a plugin's own), it is as the hub wrote it.

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/settingsInline";

const REASONS: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [/^the hub is paused$/, () => t("settingsInline.target.hubPaused")],
  [/^this thread runs on (.+) and stays there$/s, (m) => t("settingsInline.target.stays", { name: m[1]! })],
  [/^a thread inside an Isolated VM cannot move out\b/, () => t("settingsInline.target.vmOnly")],
  [/^none of its sandbox providers runs threads$/, () => t("settingsInline.target.noneRuns")],
  [/^no (.+) sandbox is connected yet$/s, (m) => t("settingsInline.target.noSandbox", { name: m[1]! })],
  [/^no (.+) sandbox is connected for threads yet; jobs run in one made on demand$/s, (m) => t("settingsInline.target.jobsOnly", { name: m[1]! })],
  [/^(.+) is paused by its operator \(.*\)$/s, (m) => t("settingsInline.target.byOperator", { name: m[1]! })],
  [/ cannot be run(?:: .*)?$/s, () => t("settingsInline.target.pluginStuck")],
  [/^(.+) is offline$/s, (m) => t("settingsInline.target.offline", { name: m[1]! })],
  [/^(.+) is paused$/s, (m) => t("settingsInline.target.paused", { name: m[1]! })],
  [/^(.+) is off$/s, (m) => t("settingsInline.target.off", { name: m[1]! })],
];

const one = (reason: string): string => {
  for (const [says, said] of REASONS) {
    const m = says.exec(reason);
    if (m) return said(m);
  }
  return reason;
};

/** The hub's reason as the app says it. Providers tried in order each say their own, by name: `Lab: …; Cloud: …`. */
export function reasonSaid(reason: string): string {
  if (localeNow() === "en") return reason;
  const each = reason.split("; ").map((part) => /^([^:]+): (.+)$/s.exec(part));
  if (each.length && each.every((m) => m && one(m[2]!) !== m[2])) return each.map((m) => t("settingsInline.target.of", { name: m![1]!, why: one(m![2]!) })).join("；");
  return one(reason);
}
