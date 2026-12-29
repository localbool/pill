// A card's share as its one-use form says it (PC-2 N3d; wiki `architecture/pill-link-cards/e2ee-channel-approval-n3d`):
// the link's terms as rows, what each answer does, and what came of it. Pure: a password is read here to be checked and
// never kept. Its kinds and its password's rule are the app's own too (`early.ts`), as this bundle holds none of the app.

import type { CardApprovalSpec, CardShareChoice, SecretIntakeKept } from "@pill/sync/frames";
import { CARD_PASSWORD_LEAST, CARD_PASSWORD_MOST, PREVIEW_WORD, TEMPLATE_WORD, sayVault } from "./early";
import { say } from "./say";
import type { Word } from "./say";

export { CARD_PASSWORD_LEAST, CARD_PASSWORD_MOST, PREVIEW_WORD, TEMPLATE_WORD, passwordTrouble } from "./early";

/** A card's kind as its share says it (a template's or a preview's name, or `interactive_html`), in a word. */
export function shareKindWord(kind: string): string {
  if (kind === "interactive_html") return say("card.miniApp");
  const own = (words: Readonly<Record<string, string>>) => (Object.hasOwn(words, kind) ? words[kind] : undefined);
  return own(TEMPLATE_WORD) ?? own(PREVIEW_WORD) ?? "";
}

const CHOICES: readonly string[] = ["allow_once", "always", "in_app_only", "decline"];

/** The answers the hub says this share takes, in its order: only ones this page knows, each once. */
export function shareOptions(card: Pick<CardApprovalSpec, "options">): Array<{ id: CardShareChoice; label: string }> {
  const seen = new Set<string>();
  return (Array.isArray(card.options) ? card.options : []).filter((o): o is { id: CardShareChoice; label: string } => CHOICES.includes(o?.id) && !seen.has(o.id) && !!seen.add(o.id));
}

/** An answer's words by the hub's (`secret_intake.rs`, `label`), and as done: *Always* names its reach. */
const LABELS: Readonly<Record<string, { word: Word; done: Word }>> = {
  "Allow once": { word: "share.once", done: "share.done.once" },
  "Always in project": { word: "share.alwaysProject", done: "share.done.alwaysProject" },
  "Always in Assistant": { word: "share.alwaysAssistant", done: "share.done.alwaysAssistant" },
  "Keep in-app": { word: "share.keepInApp", done: "share.done.inApp" },
  Decline: { word: "share.decline", done: "share.done.declined" },
};
/** An answer's button, by the label the hub gives it; one this page does not know is as the hub says it. */
export const optionWord = (label: string): string => (Object.hasOwn(LABELS, label) ? say(LABELS[label]!.word) : label);

/** When the link expires, from the hub's words for it (`secret_intake.rs`, `expires_label`); others are as it says them. */
export function expiresLabel(label: string): string {
  if (label === "Already expired") return say("share.expires.already");
  if (label === "Never") return say("share.expires.never");
  const [, under, n, unit] = /^In (<?)(\d+) (hour|day)s?$/.exec(label) ?? [];
  if (!n) return label;
  if (under) return label === "In <1 hour" ? say("share.expires.underAnHour") : label === "In <12 hours" ? say("share.expires.halfDay") : label;
  if (n === "1") return say(unit === "hour" ? "share.expires.hour" : "share.expires.day");
  return say(unit === "hour" ? "share.expires.hours" : "share.expires.days", { n });
}

/** Whether an answer lets the link out: only these take a password. */
export const isYes = (choice: CardShareChoice): boolean => choice === "allow_once" || choice === "always";

function passwordWord(card: CardApprovalSpec, typed: boolean): string {
  if (typed || card.password === "member") return say("share.password.you");
  if (card.password === "agent") return say(card.replaces_yours ? "share.password.agentReplaces" : "share.password.agent");
  return say(card.replaces_yours ? "share.password.takenOff" : "share.password.none");
}

/** The link's terms as rows, with a password `typed` or not: a guarded link never names its card in a preview. */
export function shareRows(card: CardApprovalSpec, typed: boolean): Array<[string, string]> {
  return (
    [
      [say("share.row.status"), card.already_public ? say("share.alreadyPublic") : ""],
      [say("share.row.type"), shareKindWord(card.kind)],
      // One line at a phone's width either way: a second one would move the field as it is typed in.
      [say("share.row.opensFor"), say(typed || card.password ? "share.withPassword" : "share.withLink")],
      // Of the link, as the app's own approval says it; the band's chip is of this page alone.
      [say("share.row.encryption"), say("share.notEndToEnd")],
      [say("share.row.expires"), expiresLabel(card.expires_label)],
      [say("share.row.password"), passwordWord(card, typed)],
      [say("share.row.preview"), say(typed || card.preview_hidden ? "share.previewHidden" : "share.previewShown")],
    ] as Array<[string, string]>
  ).filter(([, v]) => !!v);
}

/** What an answer does past its button's words, as a token beside them; "" for the plain yes. */
export function optionNote(choice: CardShareChoice, alreadyPublic: boolean): string {
  if (choice === "always") return say("share.note.always");
  if (choice === "in_app_only") return say(alreadyPublic ? "share.note.takesDown" : "share.note.noLink");
  if (choice === "decline") return say(alreadyPublic ? "share.note.leaves" : "share.note.nothing");
  return "";
}

/** What was answered, from what the hub kept. */
export function shareAnswered(kept: Pick<SecretIntakeKept, "meta" | "denied">): { choice: CardShareChoice; password: boolean } {
  const meta = (kept.meta && typeof kept.meta === "object" && !Array.isArray(kept.meta) ? kept.meta : {}) as { choice?: unknown; password_set?: unknown };
  const choice = typeof meta.choice === "string" && CHOICES.includes(meta.choice) ? (meta.choice as CardShareChoice) : kept.denied ? "decline" : "allow_once";
  return { choice, password: meta.password_set === true };
}

/**
 * The done page's title: its button's words, as done, *Always* with the reach its button named: `button` is the hub's own
 * label for it (`Always in project`).
 */
export function shareDoneWord(choice: CardShareChoice, button = ""): string {
  if (choice === "allow_once") return say("share.done.once");
  if (choice === "in_app_only") return say("share.done.inApp");
  if (choice === "decline") return say("share.done.declined");
  if (Object.hasOwn(LABELS, button)) return say(LABELS[button]!.done);
  return button.startsWith("Always in ") ? say("share.done.alwaysIn", { place: button.slice(10) }) : say("share.done.always");
}

/** What became of the link, as rows under it. */
export function shareDoneRows(choice: CardShareChoice, password: boolean, alreadyPublic: boolean): Array<[string, string]> {
  if (choice === "decline") return [[say("share.row.link"), say(alreadyPublic ? "share.link.stillPublic" : "share.link.notShared")]];
  if (choice === "in_app_only") return [[say("share.row.link"), say(alreadyPublic ? "share.link.takenDown" : "share.link.none")]];
  return password ? [[say("share.row.password"), say("share.password.you")]] : [];
}

/** The share was answered, withdrawn or spent since its link was made (`secret_intake.rs`, `HANDLED`). */
export const shareHandled = (reason: string): boolean => /already been handled/i.test(reason);

/** Whether the hub took no answer for the password sent with it: said under that field. */
export const passwordRefused = (reason: string): boolean => /at (?:least|most) \d+ characters|only spaces/i.test(reason);

/** Why the hub took no answer, its link still good: short, in the page's words. */
export function shareRefusal(reason: string): string {
  if (/at least \d+ characters/i.test(reason)) return sayVault("problem.atLeast", { n: String(CARD_PASSWORD_LEAST) });
  if (/at most \d+ characters/i.test(reason)) return sayVault("problem.atMost", { n: String(CARD_PASSWORD_MOST) });
  if (/only spaces/i.test(reason)) return sayVault("problem.onlySpaces");
  if (/updated while|does not take that answer/i.test(reason)) return say("share.refusal.changed");
  return say("share.refusal.notSent");
}
