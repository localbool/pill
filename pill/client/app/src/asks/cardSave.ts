// The reading of a `card_save` part: a vault card put on file with one merchant, nothing charged now. The card by the name
// it is kept under, who keeps it, why, and what they say they will charge; and how it was answered. The asker's words are
// one line each of what is seen (`seen`; the hub refuses any other); what a yes risks is never among them (`CardSaveRisk`). Pure.

import { clean } from "./preflightApproval";
import type { Fact } from "./preflightApproval";
import { seenOf } from "../secret-form/assistant";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === "string" ? v : "");

export interface CardSave {
  card: string;
  vendor: string;
  purpose: string;
  billing: string;
}

const seen = (v: unknown, most: number): string => clean(seenOf(s(v)), most);

export function readCardSave(spec: unknown): CardSave {
  const x = o(spec);
  return { card: seen(x.card, 128), vendor: seen(x.vendor, 80), purpose: seen(x.purpose, 200), billing: seen(x.billing_terms, 120) };
}

/** Its heading in the app, wherever it is drawn. */
export const cardSaveHeading = (): string => t("asks.save.heading");

/** What it rests on, as rows; none for what was not said. No site: nothing holds a fill to one. */
export const cardSaveFacts = (x: CardSave): Fact[] =>
  (
    [
      [t("asks.link.merchant"), x.vendor],
      [t("asks.reason"), x.purpose],
      [t("asks.save.billing"), x.billing],
    ] as const
  ).flatMap(([label, value]) => (value ? [{ label, value, tone: "normal" as const }] : []));

/**
 * How it was answered: saving allowed, denied, or answered in words (which allow nothing). Never "saved": Pill lets the card
 * be typed, and cannot see whether the merchant kept it.
 */
export function cardSaveDone(answer: unknown): { state: "allowed" | "denied" | "words"; word: string } {
  const kind = s(o(o(answer).value).kind);
  if (kind === "yes") return { state: "allowed", word: t("asks.save.allowed") };
  if (kind === "text") return { state: "words", word: t("asks.unl.inWords") };
  return { state: "denied", word: t("asks.unl.denied") };
}
