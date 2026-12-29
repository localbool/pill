// A share's approval ask (`crates/hub/src/cards/mod.rs`, `approval_ask`): a choice the hub raises when an agent wants a
// card out as a public pill.link. Pure: which part is one, the link's terms as the hub keeps them, and what its answers
// read as. The member may set the link's password in the same press: that answer goes by `cards.approve` (the hub
// keeps the password's hash and answers the ask itself), never in an `ask.answer`, so no record row holds it.

import type { Row } from "@pill/sync";
import { typeWord } from "../chat/cards";
import { CHOICES, optionIds } from "./cardApprovalKind";
import type { ShareChoice } from "./cardApprovalKind";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import "../i18n/catalogs/en/asks";
import "../i18n/catalogs/en/chat";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const o = (v: unknown): Row => (v && typeof v === "object" ? (v as Row) : {});

export { CARD_APPROVAL_PART, isCardApprovalPart } from "./cardApprovalKind";
export type { ShareChoice };

/**
 * Whether the ask was raised about a link that is out already, by the question the gate gives one. Its asker can rewrite
 * it, so it only sets how much room is kept while the hub's terms are read (`waitingRows`, `waitingNotes`), never a word.
 */
export const readsLive = (part: unknown): boolean => str(o(o(part).spec).question) === "Change this card's public link?";

/** Whether *Always* is offered. */
export const offersAlways = (part: unknown): boolean => optionIds(part).includes("always");

/** The link's terms the ask was raised with, from the hub's own record (`cards.approval`), never the ask's words. */
export interface ShareTerms {
  title: string;
  /** What the card is, in a word: `Stat`, `Report`. */
  kind: string;
  /** null: it never ends. */
  days: number | null;
  /** The whole hours left of an end under twelve hours off: 0 in its last one, -1 once it has ended; else null. */
  hours: number | null;
  /** Whose password the link has as asked; null: none. */
  by: "member" | "agent" | null;
  /** The password the member set is taken off, or the agent's put in its place. */
  replacesYours: boolean;
  hidden: boolean;
  /** The link is out and live as the terms are read: the ask changes it, and a no leaves it out. */
  alreadyPublic: boolean;
  /** The hub knows the card this is about: of none, or from a hub that does not say, `alreadyPublic` is only as asked. */
  cardKnown: boolean;
  /** The answer was carried out on that card. */
  used: boolean;
}

/** A card's kind as its approval says it (a template's or a preview's name, or `interactive_html`), in the app's words. */
function kindWord(kind: string): string {
  if (!kind || kind === "interactive_html") return kind ? typeWord({ kind: "interactive_html", subkind: null } as never) : "";
  const quick = typeWord({ kind: "structured", subkind: kind } as never);
  return quick === t("chat.card") ? typeWord({ kind: "preview", subkind: kind } as never) : quick;
}

/** `cards.approval`'s terms, read, with what it says beside them (`about`); null for an ask kept before the hub kept them. */
export function readTerms(raw: unknown, about: Readonly<Record<string, unknown>> = {}): ShareTerms | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Row;
  return {
    title: str(t.title),
    kind: kindWord(str(t.kind)),
    days: typeof t.expires_in_days === "number" ? t.expires_in_days : null,
    hours: typeof t.expires_in_hours === "number" ? t.expires_in_hours : null,
    by: t.password === "member" || t.password === "agent" ? t.password : null,
    replacesYours: t.replaces_yours === true,
    hidden: t.preview_hidden === true,
    alreadyPublic: t.already_public === true,
    cardKnown: about.card_known === true,
    used: about.used === true,
  };
}

/** Whether the link has a password as things stand: the one asked with, or one typed here. */
export const guarded = (t: ShareTerms | null, password: string): boolean => !!password.trim() || !!t?.by;

function passwordWord(x: ShareTerms, password: string): string {
  if (password.trim() || x.by === "member") return t("asks.share.byYou");
  if (x.by === "agent") return x.replacesYours ? t("asks.share.byAgentInstead") : t("asks.share.byAgent");
  return x.replacesYours ? t("asks.share.noneYours") : t("asks.w.none");
}

/** When the link ends. Under twelve hours in hours, never "In 0 days"; a hub that says no hours has it in under twelve. */
function expiresWord(x: ShareTerms): string {
  if (x.days === null) return t("asks.share.never");
  if (x.hours !== null ? x.hours < 0 : x.days < 0) return t("asks.share.ended");
  if (x.hours !== null) return x.hours < 1 ? t("asks.share.underHour") : x.hours === 1 ? t("asks.share.hour1") : t("asks.share.hours", { n: x.hours });
  return x.days === 0 ? t("asks.share.under12") : x.days === 1 ? t("asks.share.day1") : t("asks.share.days", { n: x.days });
}

/**
 * The terms as rows, as they stand with what is typed: a link with a password never names its card in a preview.
 * `titled`: the card is named over them already (the chat's bubble), so only its kind is a row.
 */
export function termRows(x: ShareTerms, password: string, titled = false): Array<{ label: string; value: string }> {
  return [
    ...(x.alreadyPublic ? [{ label: t("asks.share.status"), value: t("asks.share.already") }] : []),
    ...(titled ? [] : [{ label: t("asks.share.card"), value: x.title }]),
    { label: t("asks.share.type"), value: x.kind },
    { label: t("asks.share.expires"), value: expiresWord(x) },
    { label: t("asks.share.password"), value: passwordWord(x, password) },
    { label: t("asks.share.preview"), value: x.hidden || password.trim() ? t("asks.share.hidden") : t("asks.share.shown") },
  ].filter((r) => r.value);
}

/** The same rows while the terms are read, their values blank: nothing under them moves as they come. `live`: the ask
 *  reads as a change to a link that is out (`readsLive`), whose Status is a row too. */
export const waitingRows = (titled = false, live = false): Array<{ label: string; value: string }> => (live ? [t("asks.share.status")] : []).concat(titled ? [] : t("asks.share.card"), t("asks.share.type"), t("asks.share.expires"), t("asks.share.password"), t("asks.share.preview")).map((label) => ({ label, value: "\u00a0" }));

/** The share's question over its terms, as the hub's own title says it. */
export const shareHeading = (x: ShareTerms): string => (x.alreadyPublic ? t("asks.share.changeAsk", { title: x.title }) : t("asks.share.ask", { title: x.title }));

/** What *Always* covers, as its button names it: the ask's project, or the Assistant. */
export const alwaysLabel = (project: boolean): string => (project ? t("asks.share.alwaysProject") : t("asks.share.alwaysAssistant"));

/** Whether the card's link is out now, as the hub says; `unknown` where its terms could not be read. */
export type LinkOut = boolean | "unknown";
export type AnswerNote = { choice: ShareChoice; label: string; value: string };

/**
 * What an answer does where its button cannot say it: *Always* reaches past this card, and on a link that is out already
 * *Decline* leaves it out while *Keep in-app* takes it down, which the hub does from the answer itself. Each by its
 * button's words, which name the reach of *Always*: never said twice.
 */
export function answerNotes(out: LinkOut, always: boolean, project: boolean): AnswerNote[] {
  const [keep, no] = out === "unknown" ? [t("asks.share.takesAny"), t("asks.share.leavesAny")] : [t("asks.share.takes"), t("asks.share.leaves")];
  return [
    ...(always ? [{ choice: "always" as const, label: alwaysLabel(project), value: t("asks.share.future") }] : []),
    ...(out
      ? [
          { choice: "in_app_only" as const, label: t("asks.share.keepApp"), value: keep! },
          { choice: "decline" as const, label: t("inbox.w.decline"), value: no! },
        ]
      : []),
  ];
}

/** The same notes while the terms are read, for an ask that reads as a change to a link that is out: what only the hub
 *  can say is blank. */
export const waitingNotes = (always: boolean, project: boolean): AnswerNote[] => answerNotes(true, always, project).map((n) => (n.choice === "always" ? n : { ...n, value: "\u00a0" }));

/** What the ask's answer reads as once given, in a few words. */
export function shareDone(choice: ShareChoice, password: boolean, out: LinkOut = false): string {
  if (choice === "decline") return out === "unknown" ? t("asks.share.declinedAny") : out ? t("asks.share.declinedLink") : t("asks.declined");
  if (choice === "in_app_only") return out === "unknown" ? t("asks.share.keptAny") : out ? t("asks.share.keptLink") : t("asks.share.kept");
  if (choice === "always") return password ? t("asks.share.alwaysPassword") : t("asks.share.always");
  return password ? t("asks.share.oncePassword") : t("asks.share.onceDone");
}

/** What a share's part was answered with; null: nothing yet, or in words. */
export function shareChoiceOf(part: unknown): ShareChoice | null {
  const value = o(o(o(part).answer).value);
  const picked = str(value.kind) === "chosen" && Array.isArray(value.options) ? str(value.options[0]) : "";
  return CHOICES.includes(picked) ? (picked as ShareChoice) : null;
}

/**
 * A share's answer as its page and its card head it: as done, in its button's words, *Always* with its reach. Never the
 * option's own label, which for *Always* is a sentence and which its asker can rewrite. Undefined: answered in words.
 */
export function shareSaid(part: unknown, project: boolean): string | undefined {
  const choice = shareChoiceOf(part);
  return choice === "always" ? (project ? t("asks.share.saidProject") : t("asks.share.saidAssistant")) : choice ? shareDone(choice, false) : undefined;
}

/** How old an answer is before what the hub says of the link is what came of it: it takes a link down from the answer
 *  itself, a moment after. */
export const SETTLED = 5_000;

/**
 * What an answered share's page says under its answer: the card, and where its link stands as the terms are read. The
 * terms asked for (its end, its password) were the ask's, not the link's since: left out. So is a link not certain here:
 * of a card the hub does not know by this ask, one just allowed (its agent makes it as it takes the answer up), and one
 * just kept in Pill that still reads as out (`settled`: read once the answer was `SETTLED` old; still out then, it is).
 */
export function answeredRows(x: ShareTerms | null, choice: ShareChoice, settled = true): Array<{ label: string; value: string }> {
  const no = choice === "in_app_only" || choice === "decline";
  const link = !x?.cardKnown ? "" : x.alreadyPublic ? (choice === "in_app_only" && !settled ? "" : t("asks.share.public")) : no || x.used ? t("asks.share.notPublic") : "";
  return [
    { label: t("asks.share.card"), value: x ? x.title : "\u00a0" },
    { label: t("asks.share.type"), value: x ? x.kind : "\u00a0" },
    { label: t("asks.share.link"), value: link },
  ].filter((r) => r.value);
}

/** Whether a hub that has no terms of an ask may only not have them yet: its gate raises the ask a moment before it keeps
 *  them. Asked again after each of these, in ms, before it is taken at its word. */
export const TERMS_AGAIN: readonly number[] = [250, 750];
export const maybeYet = (reason: string): boolean => /not an approval this hub asked/i.test(reason);

/** Why the hub's terms of an ask were not read: it has none (no share of the gate's, or a hub from before them), or it
 *  could not say now. */
export const noTerms = (reason: string): boolean => /not an approval this hub asked|for another member|is not one of the reads|not a card read|not enabled on this hub/i.test(reason);
