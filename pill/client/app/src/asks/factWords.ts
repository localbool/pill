// The words the hub's own blocks name a proposal's fields and plain values by (`proposalFacts.ts` reads them as they are,
// to tell one field from another), said in the app's language where a card draws them. One it does not know (an integration's
// name, a model, a newer hub's field) stays as the hub said it. Pure.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** A field's name as the hub writes it, by its key in the catalog. */
const FIELDS = {
  Name: "asks.w.name",
  "When to use": "asks.fact.when",
  Text: "asks.fact.text",
  Model: "asks.w.model",
  Harness: "asks.fact.harness",
  Effort: "asks.fact.effort",
  Speed: "asks.fact.speed",
  "At once": "asks.fact.atOnce",
  "Threads at once": "asks.fact.threadsAtOnce",
  Source: "asks.fact.source",
  Fallbacks: "asks.fact.fallbacks",
  "Where it runs": "asks.fact.where",
  Target: "asks.fact.where",
  "Read only": "asks.fact.readOnly",
  "Auto start tasks": "asks.fact.autoStart",
  "Approval level": "asks.fact.approval",
  "Can approve": "asks.fact.canApprove",
  "May use": "asks.fact.mayUse",
  Integrations: "asks.fact.integrations",
  Places: "asks.fact.places",
  "Picks up": "asks.fact.picksUp",
  "Drafts outward messages": "asks.fact.drafts",
  "Quiet timeout": "asks.fact.quiet",
  "Context compaction": "asks.fact.compaction",
  Compact: "asks.fact.compaction",
  "Context window": "asks.fact.window",
  "Compact when idle over": "asks.fact.compactOver",
  "Fresh session when idle over": "asks.fact.freshOver",
  "Prompt cache lifetime": "asks.fact.cache",
  Scope: "asks.fact.scope",
  Role: "asks.w.role",
  Origin: "asks.fact.origin",
  Kind: "asks.fact.kind",
  Private: "asks.fact.private",
  Answers: "asks.fact.answers",
  Replaces: "asks.fact.replaces",
} as const;

/** A plain value as the hub, or the card in its place, writes it: small or capital, by its key. */
const VALUES = {
  none: "asks.w.none",
  on: "asks.w.on",
  off: "asks.w.off",
  set: "asks.fact.set",
  default: "asks.fact.default",
  standard: "asks.fact.standard",
  workspace: "asks.workspace",
  "no limit": "asks.fact.noLimit",
  "no model": "asks.fact.noModel",
  "default model": "asks.fact.defaultModel",
  "workspace default": "asks.w.workspaceDefault",
} as const;

const known = <T extends object>(of: T, key: string): key is Extract<keyof T, string> => Object.hasOwn(of, key);

/** A field's name as a card says it. */
export const factLabel = (label: string): string => (known(FIELDS, label) ? t(FIELDS[label]) : label);

/** A field's value as a card says it: one of the plain ones in the app's words, in the case it came in. */
export function factValue(value: string): string {
  const key = value.trim().toLowerCase();
  if (!known(VALUES, key)) return value;
  const said = t(VALUES[key]);
  return /^[a-z]/.test(value.trim()) ? said.charAt(0).toLowerCase() + said.slice(1) : said;
}
