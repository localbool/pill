// A pre-flight approval as Inbox's row says it: its category alone, read from the part. The whole of one is read by
// `preflightApproval.ts`, which its card brings with it. Pure.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

export type PreflightCategory = "mutation" | "signature" | "finance" | "deploy" | "pull_request";
const CATEGORIES: readonly PreflightCategory[] = ["mutation", "signature", "finance", "deploy", "pull_request"];

/** The category a part's spec names; `mutation` for one it does not, or one this app does not know. */
export function categoryOf(spec: unknown): PreflightCategory {
  const c = spec && typeof spec === "object" && !Array.isArray(spec) ? (spec as { category?: unknown }).category : undefined;
  return CATEGORIES.includes(c as PreflightCategory) ? (c as PreflightCategory) : "mutation";
}

/** What a row in Inbox prints for one: it has no tick, it is reviewed on its ask. */
export function preflightRowWords(spec: unknown): string {
  const c = categoryOf(spec);
  return c === "signature" ? t("inbox.pre.reviewSign") : c === "finance" ? t("inbox.pre.reviewPayment") : c === "deploy" ? t("inbox.pre.reviewDeploy") : c === "pull_request" ? t("inbox.pre.reviewPr") : t("inbox.pre.reviewChange");
}
