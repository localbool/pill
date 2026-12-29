// What a hub refusal says to a person, and the hygiene the Assistant's screens keep: the marks, ids and names no words of
// theirs may show. On its own: the first screen says a refusal, and `logic.ts` is the Assistant's whole screen. Pure.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/chat";

const s = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

// -------------------------------------------------------------- hygiene

/** Words and marks the Assistant never shows (owner review, 2026-11-28). */
export const BANNED_COPY: readonly RegExp[] = [
  /Agent tools/i,
  /Who can run this/i,
  /Held message/i,
  /Not answered/i,
  /Texted you at/i,
  /Full control/i,
  /Can act for you/i,
  /Answers only/i,
  /Expected \(pre-approved/i,
  /Number on file/i,
  /All lines/i,
  // "All channels" is the spec's own word now (7.8, Approved's filter row): no longer banned.
];
/** An internal id (`ctc_…`), a place target string (`sandbox:…`) or a tool's dotted name. */
export const INTERNAL: readonly RegExp[] = [
  /\b(?:prj|out|itm|thg|ask|ntc|rul|rol|thr|wak|plc|job|pag|not|mem|ctc|dev|nod|rtn|run|con|res|hld|pbk|gac|prl|trn|rcl|bch|bpo|cmp|enr|sbx|prq|arq|apv|aud|aam|asb|att)_[0-9A-HJKMNP-TV-Z]{6,}/,
  /\b(?:sandbox|vm|node|place):[a-z]{3}_/,
  /\bassistant\.[a-z_]+/,
  /\b(?:recall|threads|places|sandboxes|hub)\.[a-z_]{3,}/,
];
/** A command's own name (`add_owner_line`), a backticked name, or a row reference (`contact/ctc_…`). */
export const RPC: readonly RegExp[] = [
  /`[^`\n]+`/,
  /\b(?:add_owner_line|remove_owner_line|set_tier|reply_once|dismiss_match|update_preapproval|revoke_preapproval|set_unknown|confirm_preapproval|runs_at|audit_id)\b/,
  /\bRowRef\b/,
  /\b[a-z_]+\/[a-z]{3}_[0-9A-HJKMNP-TV-Z]{6,}/,
];
/** What is wrong with text a person can read here; empty when nothing is. */
export function hygiene(text: string): string[] {
  const out: string[] = [];
  if (text.includes("·")) out.push("a mid-dot");
  if (text.includes("•")) out.push("a bullet");
  if (/&(?:middot|bull|#183|#8226);/.test(text)) out.push("an escaped mid-dot");
  for (const re of RPC) {
    const m = re.exec(text);
    if (m) out.push(`command name ${m[0]}`);
  }
  for (const re of BANNED_COPY) if (re.test(text)) out.push(`banned copy ${re}`);
  for (const re of INTERNAL) {
    const m = re.exec(text);
    if (m) out.push(`internal name ${m[0]}`);
  }
  return out;
}

// ---------------------------------------------------------- what a refusal says

/** Refusals the hub words for its own logs, in the owner's words. First match wins. */
const REFUSALS = (): ReadonlyArray<readonly [RegExp, string]> => [
  [/add_owner_line|never approved as a sender|never made the owner|added to you with|owner on every line/i, t("chat.no.ownChannels")],
  [/is the owner's|owner's alone|members? only|not allowed/i, t("chat.no.onlyYou")],
  [/request is not waiting|no longer waiting/i, t("chat.no.dealt")],
  [/pre-?approval (?:has expired|is used|was revoked)|used or revoked/i, t("chat.no.preGone")],
  [/changed again since/i, t("chat.no.undoLater")],
  [/cannot be undone|can no longer be undone/i, t("chat.no.cantUndo")],
  [/no answer from the hub|not reached|unreachable|timed? ?out|network/i, t("chat.avatar.noHub")],
  [/signed out/i, t("chat.no.signedOut")],
  [/choose where it runs/i, t("chat.no.chooseRuns")],
];

/** A hub refusal as a person reads it: never an id, a command's name or a row reference. */
export function humanError(reason: unknown): string {
  const raw = s(reason).trim();
  if (!raw) return t("chat.no.failed");
  for (const [re, words] of REFUSALS()) if (re.test(raw)) return words;
  if (hygiene(raw).length || /[{}<>]|::|=>/.test(raw)) return t("chat.no.failed");
  // The hub's own sentence, made one: a capital, `: ` as a stop, a full stop.
  const said = raw.replace(/:\s+/g, ". ").replace(/\s+/g, " ");
  const sentences = said.split(/(?<=\.)\s+/).map((x) => x.charAt(0).toUpperCase() + x.slice(1));
  const out = sentences.join(" ");
  return /[.!?]$/.test(out) ? out : `${out}.`;
}
