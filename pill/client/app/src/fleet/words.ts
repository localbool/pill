// Fleet updates in words a person reads: why a node's update did not go, by
// its code (`pill_proto::fleet::FailureCode`), never in the node's own words
// (a URL, an OS error, an order's id stay in the hub's log); a version as
// released, without its build's commit; and a refusal only when it reads as
// a sentence. Pure, so the units test it without a page.

import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

export type FailureCode =
  | "no_artifact"
  | "fetch_failed"
  | "no_space"
  | "verify_failed"
  | "incompatible"
  | "busy"
  | "swap_failed"
  | "start_failed"
  | "timed_out"
  | "no_ack"
  | "stalled"
  | "unsupported"
  | "release_unavailable"
  | "desktop_managed"
  | "no_watchdog"
  | "too_many_failed"
  | "different_channel"
  | "sandbox"
  | "other";

/** Each code in words. `other` says nothing more than the state beside it does. */
export const FAILURE: Readonly<Record<FailureCode, string>> = {
  get no_artifact() { return t("fleet.words.noBuildSystem"); },
  get fetch_failed() { return t("fleet.words.downloadFailed"); },
  get no_space() { return t("fleet.words.notEnoughFreeDiskSpace"); },
  get verify_failed() { return t("fleet.words.failedVerification"); },
  get incompatible() { return t("fleet.words.notCompatibleMachine"); },
  get busy() { return t("fleet.words.anotherUpdateWasUnderWay"); },
  get swap_failed() { return t("fleet.words.couldntInstall"); },
  get start_failed() { return t("fleet.words.newVersionDidntStart"); },
  get timed_out() { return t("fleet.words.timedOut"); },
  get no_ack() { return t("fleet.words.machineDidntRespond"); },
  get stalled() { return t("fleet.words.updateStalled"); },
  get unsupported() { return t("fleet.words.cantUpdateItself"); },
  get release_unavailable() { return t("fleet.words.releaseNotAvailable"); },
  get desktop_managed() { return t("fleet.words.updatesDesktopApp"); },
  get no_watchdog() { return t("fleet.words.updatesHand"); },
  get too_many_failed() { return t("fleet.words.tooManyMachinesFailed"); },
  get different_channel() { return t("fleet.words.anotherReleaseTrack"); },
  get sandbox() { return t("fleet.words.newSandboxesStartUpdated"); },
  other: "",
};

/** A code's words; one this app does not know reads as `other`. */
export function failure(code: unknown): string {
  return typeof code === "string" && Object.hasOwn(FAILURE, code) ? FAILURE[code as FailureCode] : FAILURE.other;
}

/** A version as released: no quotes, no `v`, no build metadata (`+…`), no `git describe` tail (`-3-g1a2b3c4`, `-dirty`). */
export function plainVersion(v: unknown): string {
  let s = typeof v === "string" ? v.trim() : "";
  s = s.replace(/^["'`]+|["'`]+$/g, "").replace(/^v(?=\d)/, "");
  s = s.replace(/\+.*$/, "");
  s = s.replace(/-dirty$/, "");
  s = s.replace(/(?:-\d+)?-g[0-9a-f]{6,40}$/i, "");
  return s;
}

/**
 * A refusal in a sentence, else `fallback`. A reason that names a command, a field, an id, an address or a
 * quoted value is the hub's grammar, not words for a person.
 */
export function refusal(reason: unknown, fallback: string): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (!r || r.length > 140) return fallback;
  if (/[`"{}[\]<>\\/|=]|_|:\/\/|\b[a-z]{3}-[0-9a-z]{6,}|\b(error|errno|exit|panic|os)\b|\.[a-z]/i.test(r)) return fallback;
  return r.charAt(0).toUpperCase() + r.slice(1);
}
