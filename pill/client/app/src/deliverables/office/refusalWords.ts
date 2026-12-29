// The engine's refusals and failures in the words a person reads: short, no codes, no part names, no hashes.

import type { OfficeKind, RefusalCode } from "./officeTypes";
import { refusedByChange } from "./redlineModel";
import { isEngineUnavailable, isRefusal, isWasmCrash } from "./wasmClient";
import "../../i18n/catalogs/en/deliverables";
import { activeLocale } from "../../i18n/store";
import { t } from "../../i18n/t";

export const REFUSAL_WORDS: Readonly<Record<RefusalCode, string>> = {
  get stale_hash() { return t("deliverables.refusal.stale"); },
  get precondition_failed() { return t("deliverables.refusal.precondition"); },
  get target_not_found() { return t("deliverables.refusal.targetGone"); },
  get unsupported() { return t("deliverables.refusal.unsupported"); },
  get invalid() { return t("deliverables.refusal.invalid"); },
  get protected() { return t("deliverables.office.protected"); },
  get kind_mismatch() { return t("deliverables.refusal.kind"); },
  get preservation_failed() { return t("deliverables.refusal.preserve"); },
  get unreadable() { return t("deliverables.refusal.unreadable"); },
  get write_failed() { return t("deliverables.refusal.write"); },
  get limit_exceeded() { return t("deliverables.refusal.limit"); },
};

export const SESSION_WORDS = {
  get crashed() { return t("deliverables.session.crashed"); },
  get restored() { return t("deliverables.session.restored"); },
  get tooMany() { return t("deliverables.session.tooMany"); },
  get conflict() { return t("deliverables.save.conflict"); },
  get saveFailed() { return t("deliverables.session.saveFailed"); },
  get editFailed() { return t("deliverables.session.editFailed"); },
  get openFailed() { return t("deliverables.office.thisFileCouldNotBeOpened"); },
  get openCrashed() { return t("deliverables.session.openCrashed"); },
  get held() { return t("deliverables.session.held"); },
  get notKept() { return t("deliverables.session.notKept"); },
} as const;

/**
 * Why a file itself never opens here: locked with a password, something else inside, past the engine's limits, or
 * nothing the engine can read.
 */
export type UnopenedWhy = "password" | "foreign" | "large" | "unreadable";

/** The program each kind of file is made in, and what is said of a file that is not one. */
const PROGRAM = {
  xlsx: { name: "Excel", not: "deliverables.office.anExcel" },
  docx: { name: "Word", not: "deliverables.office.aWord" },
  pptx: { name: "PowerPoint", not: "deliverables.office.aPowerPoint" },
} as const satisfies Record<Exclude<OfficeKind, "unknown">, { name: string; not: string }>;

/**
 * The engine's own limits (`crates/office` `PackageLimits`, `OfficeError`), by its words: it refuses a file past one
 * with the code it gives a damaged file. They bound what a file unpacks to (a crafted one would fill the page's memory),
 * never how many bytes it is. Nothing is wrong with such a file, so saving it again never helps.
 * `office-built-in.test.mjs` opens a file past each limit with the real engine, so new words there fail here.
 */
const PAST_LIMIT = [
  /^too many ZIP entries: /,
  /^entry [\s\S]* is too large: \d+ bytes uncompressed /,
  /^package is too large: /,
  /^entry [\s\S]* has a suspicious compression ratio /,
  /^XML part [\s\S]* holds more than \d+ nodes$/,
  /^an element of XML part [\s\S]* has more than \d+ attributes$/,
  /^XML part [\s\S]* nests deeper than \d+ elements$/,
];

/** What opening's failure says of the file itself; null when it says nothing of it (the engine, the network, the address). */
export function unopenedBy(e: unknown): "large" | "unreadable" | null {
  if (!isRefusal(e) || e.code !== "unreadable") return null;
  return PAST_LIMIT.some((words) => words.test(e.message)) ? "large" : "unreadable";
}

/**
 * What a file that never opens says in the editor's place: what is wrong, then the way back in. It ends at More's own
 * "Upload revised file" only where the surface offers it (`upload`: never on a card, for an older version, in Compare, or
 * for a file in Files that is no deliverable). A file past the engine's limits has no way back in and nothing wrong with
 * it: `next` is empty, and the card says its kind and size there. `kind` is what the file claims to be, `ext` the
 * extension it is saved with.
 */
export function unopenedWords(why: UnopenedWhy, kind: Exclude<OfficeKind, "unknown">, ext: string, upload: boolean): { why: string; next: string } {
  const { name, not } = PROGRAM[kind];
  const as = `.${ext || kind}`;
  switch (why) {
    case "password":
      return { why: t("deliverables.office.lockedWithAPassword"), next: t(upload ? "deliverables.office.dropPasswordUp" : "deliverables.office.dropPassword", { name }) };
    case "foreign":
      return { why: t(not), next: t(upload ? "deliverables.office.exportAsUp" : "deliverables.office.exportAs", { as }) };
    case "large":
      return { why: t("deliverables.office.opensIn", { name }), next: "" };
    case "unreadable":
      return { why: t("deliverables.office.thisFileCantBeRead"), next: t(upload ? "deliverables.office.saveAsUp" : "deliverables.office.saveAs", { name, as }) };
  }
}

/** Text that names the file's insides (a part, a hash, an id) and is not for people. */
const INNARDS = /[0-9a-f]{16,}|\.xml|\.rels|\/|\bpatch \d+|\b(?:rId|w14|r:id)\b/i;

/** A reason the engine gave in plain words, kept when it says something people can use ("anchors a comment"). */
function reasonOf(message: string): string | null {
  const m = /unsupported: (.+)$/i.exec(message);
  const reason = (m?.[1] ?? "").trim();
  if (!reason || reason.length > 140 || INNARDS.test(reason)) return null;
  return reason;
}

/** What to say about a failure, by what was being done: an edit (or undo), a save, or opening the file. */
export function failureWords(e: unknown, doing: "edit" | "save" | "open" = "edit"): string {
  if (isEngineUnavailable(e)) return e.message;
  if (isWasmCrash(e)) return doing === "open" ? SESSION_WORDS.openCrashed : SESSION_WORDS.crashed;
  if (isRefusal(e)) {
    const base = REFUSAL_WORDS[e.code] ?? REFUSAL_WORDS.write_failed;
    if (e.code === "unsupported") {
      const said = reasonOf(e.message);
      // The engine gives its reason in English alone: in another language what is said of any such part stands, but for
      // a tracked change in the way, which has words of its own (`redlineModel.ts` `refusedByChange`).
      const reason = activeLocale() === "en" ? said : null;
      if (said && !reason && refusedByChange(said)) return t("deliverables.redline.settleFirst");
      if (reason) {
        const r = reason.replace(/^the (paragraph|cell|shape|slide|target|table) /i, "").replace(/\.$/, "");
        // "holds tracked changes" reads after "it"; "the deck has no notes master" stands on its own.
        return `This part can't be edited here: ${/^(holds|anchors|is|has|contains|carries|sits|belongs|spans)\b/i.test(r) ? `it ${r}` : r}.`;
      }
    }
    return base;
  }
  return doing === "save" ? SESSION_WORDS.saveFailed : doing === "open" ? SESSION_WORDS.openFailed : SESSION_WORDS.editFailed;
}
