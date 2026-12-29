// Settings → Integrations, a built-in's one-click way in (`auth.local_secret_import`, waves/active #26461): the machine
// that keeps the profile reads its one secret itself, read-only, from an app the member is signed in to there (the
// Flighty app on a Mac), and keeps it sealed beside the profile's other secrets. The sheet never sees the secret: it
// asks the hub once (`profileSecretImport`) and is told which keys were kept, and the account's name where the app
// says one. What is here is pure, for SetupSheet.tsx and SetupKinds.tsx and their tests: which way a sheet starts on
// for the machine chosen, whether a way works on that machine, which ways an older profile may sign in again with, and
// the machine's refusals as the sheet says them.

import { endStop } from "../../shell/refusals";
import { osWord } from "./catalog";
import type { RawWay } from "./types";
import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

/** Each importer the node carries, by its manifest name: the app it reads, its one system, and what a profile reads. */
export const IMPORT_SOURCES: Readonly<Record<string, { app: string; os: string; reads: string }>> = {
  flighty_macos_app: { app: "Flighty", os: "macOS", get reads() { return t("settingsInline.localImport.flightsGatesDelaysFriends"); } },
};

/** The way signs in on one click from an app on its machine. */
export const importsLocally = (w: RawWay | undefined): boolean => !!w?.local_secret_import;

/** The app a one-click way reads ("Flighty"), else the integration's own name. */
export const appOf = (w: RawWay | undefined, fallback: string): string => IMPORT_SOURCES[w?.local_secret_import ?? ""]?.app ?? fallback;

/** The systems a way works on, as these screens say them ("macOS"); empty: every one the integration runs on. */
export const waySystems = (w: RawWay | undefined): string[] => (w?.os_support ?? []).map((o) => osWord(o));

/** Whether a way works on a machine of system `os`: yes where the way names none, or the machine's is not known yet. */
export function wayFits(w: RawWay | undefined, os: string | undefined): boolean {
  const list = waySystems(w);
  const o = osWord(os);
  return !list.length || !o || list.includes(o);
}

/** The ways name systems of their own, or one signs in from an app: the sheet picks the way for the machine. */
export const waysByMachine = (ways: readonly RawWay[] | null | undefined): boolean => !!ways?.some((w) => !!w.os_support?.length || importsLocally(w));

/**
 * The way a sheet starts on for a machine of system `os`, among `ways`: the one-click way where it works there, else the
 * first that does (a Mac: the Flighty app; Linux: Account token). `keep` where the ways name no systems, or the machine's
 * is not known yet, or none fits.
 */
export function wayForMachine(ways: readonly RawWay[] | null | undefined, os: string | undefined, keep = ""): string {
  if (!ways || !waysByMachine(ways) || !osWord(os)) return keep;
  const fits = ways.filter((w) => wayFits(w, os));
  return (fits.find(importsLocally) ?? fits[0])?.id ?? keep;
}

/** The secrets a way keeps, by name, sorted: two ways that keep the same ones keep one profile alike (the hub holds a
 * secret's name to one variable across every way in). */
const keeps = (w: RawWay | undefined): string => (w?.secrets ?? []).map((s) => s.name).sort().join(",");

/**
 * The ways a profile signed in again may use: its own, and, where it or the other signs in from an app, another
 * `api_key_guided` way that keeps the very same secrets. An older pasted-token Flighty profile refreshes from the
 * Flighty app on a Mac; a Flighty app profile may paste a token instead (on Linux, or where the Mac refused). One alone:
 * its way is fixed.
 */
export function againWays(ways: readonly RawWay[] | null | undefined, own: string): RawWay[] {
  if (!ways) return [];
  const mine = ways.find((w) => w.id === own);
  if (!mine) return [];
  const same = (w: RawWay) => w.flow === "api_key_guided" && mine.flow === "api_key_guided" && !!keeps(w) && keeps(w) === keeps(mine);
  return ways.filter((w) => w.id === own || ((importsLocally(mine) || importsLocally(w)) && same(w)));
}

/**
 * The machine's refusals of a one-click sign-in, each said as it is (an actionable step: install, allow, sign in, update
 * or switch): the hub passes the machine's own sentence on. One sentence loses its last stop and two keep it (`endStop`),
 * as the sheet says every fault.
 */
export const IMPORT_REFUSALS: readonly string[] = [
  "Flighty app was not found on this Mac. Install Flighty from the App Store and sign in, or switch to Account token.",
  "macOS blocked Pill from reading Flighty's app data. Allow Full Disk Access for Pill in System Settings → Privacy & Security, then try again.",
  "Flighty is installed on this Mac, but you aren't signed in yet. Open Flighty and sign in, then try again.",
  "Flighty's local sign-in token wasn't in the expected format. Open Flighty to refresh your sign-in, or switch to Account token.",
  "One-click Flighty sign-in is only available on macOS. Choose your Mac or switch to Account token.",
  "Update pill.dev on this machine for one-click Flighty sign-in, or switch to Account token.",
  "Pill read Flighty's sign-in but couldn't keep it on this Mac. Try again, or switch to Account token.",
  "Pill couldn't safely read Flighty's app data on this Mac. Open Flighty once, then try again, or switch to Account token.",
  "macOS is waiting for permission to read Flighty's app data. Answer the macOS prompt on this Mac, then try again, or switch to Account token.",
  "This machine can't read that sign-in: update Pill on it, or switch to Account token.",
  "Sign-in was canceled before it finished.",
];
/** Each of them as the sheet says it, in the same order. */
const REFUSAL_SAID = [
  "settingsInline.localImport.notFound",
  "settingsInline.localImport.blocked",
  "settingsInline.localImport.notSignedIn",
  "settingsInline.localImport.badFormat",
  "settingsInline.localImport.macOnly",
  "settingsInline.localImport.updateForFlighty",
  "settingsInline.localImport.notKept",
  "settingsInline.localImport.unsafe",
  "settingsInline.localImport.waiting",
  "settingsInline.localImport.updateMachine",
  "settingsInline.localImport.canceled",
] as const;

/** What a refusal is about: `app` (install, sign in or open it), `access` (allow it, or answer macOS's prompt),
 * `update`, `os`, `keep` (read, then not kept). */
export type ImportMiss = "app" | "access" | "update" | "os" | "keep" | "";

/** A machine's refusal of a one-click sign-in as the sheet says it, and what it is about; "" for any other reason. */
export function importRefusal(reason: string): { words: string; miss: ImportMiss } {
  const said = String(reason ?? "").trim().replace(/\s+/g, " ");
  const known = IMPORT_REFUSALS.find((r) => said === r || said.endsWith(r));
  if (!known) return { words: "", miss: "" };
  // "pill.dev" is the program a machine runs: the sheet says Pill, as everywhere else.
  const words = endStop(t(REFUSAL_SAID[IMPORT_REFUSALS.indexOf(known)]!));
  const miss: ImportMiss = /Full Disk Access|waiting for permission/.test(known)
    ? "access"
    : /^Update |update Pill on it/.test(known)
      ? "update"
      : /only available on macOS/.test(known)
        ? "os"
        : /couldn't keep it/.test(known)
          ? "keep"
          : "app";
  return { words, miss };
}

/** The account's name as the sheet shows it: one line, no control characters, at most 80 characters; "" for none. */
export function accountWords(label: unknown): string {
  const s = typeof label === "string" ? label : "";
  // eslint-disable-next-line no-control-regex
  const one = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  // Never a token: a name that reads like one (three dotted parts, no space) is not shown.
  if (!one || (/^eyJ/.test(one) || (!one.includes(" ") && one.split(".").length >= 3))) return "";
  // By code points, as the machine counts characters: a name of emoji or accents is never cut inside a character.
  const points = Array.from(one);
  return points.length > 80 ? `${points.slice(0, 79).join("")}…` : one;
}
