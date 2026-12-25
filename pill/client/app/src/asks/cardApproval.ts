// A share's approval ask (`crates/hub/src/cards/mod.rs`, `approval_ask`): a choice the hub raises when an agent wants a
// card out as a public pill.link. Pure: which part is one, the link's terms as the hub keeps them, and what its answers
// read as. The member may set the link's password in the same press: that answer goes by `cards.approve` (the hub
// keeps the password's hash and answers the ask itself), never in an `ask.answer`, so no record row holds it.

import type { Row } from "@pill/sync";
import { typeWord } from "../chat/cards";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const o = (v: unknown): Row => (v && typeof v === "object" ? (v as Row) : {});

/** The part's id and its options', as the hub's gate names them. */
export const CARD_APPROVAL_PART = "share";
export type ShareChoice = "allow_once" | "always" | "in_app_only" | "decline";
const CHOICES: readonly string[] = ["allow_once", "always", "in_app_only", "decline"];

const optionIds = (part: unknown): string[] => (Array.isArray(o(o(part).spec).options) ? (o(o(part).spec).options as Row[]).map((x) => str(x.id)) : []);

/** Whether a part is a share's approval: the gate's own part, with the gate's options and no other. */
export function isCardApprovalPart(part: unknown): boolean {
  if (str(o(part).id) !== CARD_APPROVAL_PART || str(o(o(part).spec).kind) !== "choice") return false;
  const ids = optionIds(part);
  return ids.includes("allow_once") && ids.includes("in_app_only") && ids.includes("decline") && ids.every((id) => CHOICES.includes(id));
}

/** Whether *Always* is offered. */
export const offersAlways = (part: unknown): boolean => optionIds(part).includes("always");

/** The link's terms the ask was raised with, from the hub's own record (`cards.approval`), never the ask's words. */
export interface ShareTerms {
  title: string;
  /** What the card is, in a word: `Stat`, `Report`. */
  kind: string;
  /** null: it never ends. */
  days: number | null;
  /** Whose password the link has as asked; null: none. */
  by: "member" | "agent" | null;
  /** The password the member set is taken off, or the agent's put in its place. */
  replacesYours: boolean;
  hidden: boolean;
  /** The link is out and live already: the ask changes it, and a no leaves it out. */
  alreadyPublic: boolean;
}

/** A card's kind as its approval says it (a template's or a preview's name, or `interactive_html`), in the app's words. */
function kindWord(kind: string): string {
  if (!kind || kind === "interactive_html") return kind ? typeWord({ kind: "interactive_html", subkind: null } as never) : "";
  const quick = typeWord({ kind: "structured", subkind: kind } as never);
  return quick === "Card" ? typeWord({ kind: "preview", subkind: kind } as never) : quick;
}

/** `cards.approval`'s terms, read; null for an ask kept before the hub kept them. */
export function readTerms(raw: unknown): ShareTerms | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Row;
  return {
    title: str(t.title),
    kind: kindWord(str(t.kind)),
    days: typeof t.expires_in_days === "number" ? t.expires_in_days : null,
    by: t.password === "member" || t.password === "agent" ? t.password : null,
    replacesYours: t.replaces_yours === true,
    hidden: t.preview_hidden === true,
    alreadyPublic: t.already_public === true,
  };
}

/** Whether the link has a password as things stand: the one asked with, or one typed here. */
export const guarded = (t: ShareTerms | null, password: string): boolean => !!password.trim() || !!t?.by;

function passwordWord(t: ShareTerms, password: string): string {
  if (password.trim() || t.by === "member") return "Set by you";
  if (t.by === "agent") return t.replacesYours ? "Set by the agent, in place of yours" : "Set by the agent";
  return t.replacesYours ? "None, yours is taken off" : "None";
}

/**
 * The terms as rows, as they stand with what is typed: a link with a password never names its card in a preview.
 * `titled`: the card is named over them already (the chat's bubble), so only its kind is a row.
 */
export function termRows(t: ShareTerms, password: string, titled = false): Array<{ label: string; value: string }> {
  return [
    ...(t.alreadyPublic ? [{ label: "Status", value: "Already public" }] : []),
    ...(titled ? [] : [{ label: "Card", value: t.title }]),
    { label: "Type", value: t.kind },
    { label: "Expires", value: t.days === null ? "Never" : t.days === 1 ? "In 1 day" : `In ${t.days} days` },
    { label: "Password", value: passwordWord(t, password) },
    { label: "Link preview", value: t.hidden || password.trim() ? "Hidden" : "Shown" },
  ].filter((r) => r.value);
}

/** The same rows while the terms are read, their values blank: nothing under them moves as they come. */
export const waitingRows = (titled = false): Array<{ label: string; value: string }> => (titled ? [] : ["Card"]).concat("Type", "Expires", "Password", "Link preview").map((label) => ({ label, value: "\u00a0" }));

/** The share's question over its terms, as the hub's own title says it. */
export const shareHeading = (t: ShareTerms): string => (t.alreadyPublic ? `Change the public link of "${t.title}"?` : `Share "${t.title}" as a public link?`);

/** What *Always* covers, as its button names it: the ask's project, or the Assistant. */
export const alwaysLabel = (project: boolean): string => (project ? "Always in project" : "Always in Assistant");

/**
 * What an answer does where its button cannot say it: *Always* reaches past this card, and on a link that is out already
 * *Decline* leaves it out while *Keep in-app* has the agent take it down. Each by its button's words, which name the
 * reach of *Always*: never said twice. The hub takes the link down as the agent takes the answer up, not at the press
 * (itm_01MAHR5J4E5RNY3PMC26AX3VFD): the words say who does it, and never that it is done.
 */
export function answerNotes(t: ShareTerms | null, always: boolean, project: boolean): Array<{ choice: ShareChoice; label: string; value: string }> {
  return [
    ...(always ? [{ choice: "always" as const, label: alwaysLabel(project), value: "Approves future public cards" }] : []),
    ...(t?.alreadyPublic
      ? [
          { choice: "in_app_only" as const, label: "Keep in-app", value: "Agent takes the link down" },
          { choice: "decline" as const, label: "Decline", value: "Link stays public" },
        ]
      : []),
  ];
}

/** What the ask's answer reads as once given, in a few words. A live link comes down as the agent takes the answer up,
 *  not as it is given: said as on its way. */
export function shareDone(choice: ShareChoice, password: boolean, alreadyPublic = false): string {
  if (choice === "decline") return alreadyPublic ? "Declined \u00b7 link still public" : "Declined";
  if (choice === "in_app_only") return alreadyPublic ? "Kept in-app \u00b7 link coming down" : "Kept in-app only";
  if (choice === "always") return password ? "Always allowed · this card has your password" : "Always allowed";
  return password ? "Allowed once · with your password" : "Allowed once";
}

/** Whether a hub that has no terms of an ask may only not have them yet: its gate raises the ask a moment before it keeps
 *  them. Asked again after each of these, in ms, before it is taken at its word. */
export const TERMS_AGAIN: readonly number[] = [250, 750];
export const maybeYet = (reason: string): boolean => /not an approval this hub asked/i.test(reason);

/** Why the hub's terms of an ask were not read: it has none (no share of the gate's, or a hub from before them), or it
 *  could not say now. */
export const noTerms = (reason: string): boolean => /not an approval this hub asked|for another member|is not one of the reads|not a card read|not enabled on this hub/i.test(reason);
