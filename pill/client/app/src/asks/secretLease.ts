// A secret lease (`PartSpec::SecretLease`, NI-P3; single-item leases, NI-W4): one vault item lent to one destination
// for a bounded time, never its value. The vault is unlocked for that one lease alone: the member types the vault's
// own credential (a Bitwarden master password, an OpenBao token) on the part, a native shell proves its owner too (Face
// ID, Touch ID, a fingerprint or its passcode), then approves the one lease; the hub fetches that item and locks the
// vault again at once. There is no long-lived unlock. An active lease can be revoked at once.
// How this device proves its owner is a small state machine (`verifierFor`, `unlockPlan`, `afterPrompt`) that fails
// closed: nothing unlocks while it is still being read, a native shell never unlocks without its own check, and a check
// refused or cancelled stays refused, never a quieter way in.
// Here, the pure reading of such a part and the phase it stands in, from the hub's own fields (`vault_state`,
// `vault_unlocked_until`, `lease_id`, `lease_expires_at`, `lease_status`) and the clock. No field here ever holds a
// secret's value, and none is read: only names, places and times. The credential typed is never read here. Pure.

import { clean } from "./preflightApproval";
import type { PlatformKind } from "../platform/types";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

type Obj = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const ms = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

export const SECRET_LEASE = "secret_lease";

export type VaultState = "locked" | "unlocked" | "unlocking" | "error";
export type LeaseStatus = "pending" | "active" | "used" | "expired" | "revoked" | "denied";
const VAULT: readonly VaultState[] = ["locked", "unlocked", "unlocking", "error"];
const LEASE: readonly LeaseStatus[] = ["pending", "active", "used", "expired", "revoked", "denied"];

/** The bounds of a lease's length (`ttl_secs`), as the record has them. */
export const LEASE_MIN_SECS = 60;
export const LEASE_MAX_SECS = 86_400;

export interface SecretLease {
  vaultIntegration: string;
  vaultProfile: string;
  vaultProfileId: string;
  itemName: string;
  itemRef: string;
  targetHost: string;
  targetIntegration: string;
  env: string;
  ttlSecs: number;
  why: string;
  vaultState: VaultState | "";
  vaultUnlockedUntil: number | null;
  leaseId: string;
  leaseExpiresAt: number | null;
  leaseStatus: LeaseStatus | "";
}

/** A lease's id as the hub mints it (`slse_<ulid>`), else none. */
export const leaseIdOf = (v: unknown): string => (/^slse_[0-9A-HJKMNP-TV-Z]{26}$/.test(s(v).trim()) ? s(v).trim() : "");

export function readSecretLease(spec: unknown): SecretLease {
  const x = o(spec);
  const ttl = typeof x.ttl_secs === "number" && Number.isFinite(x.ttl_secs) ? Math.trunc(x.ttl_secs) : 0;
  const vs = s(x.vault_state) as VaultState;
  const ls = s(x.lease_status) as LeaseStatus;
  return {
    vaultIntegration: clean(x.vault_integration, 128),
    vaultProfile: clean(x.vault_profile, 120),
    vaultProfileId: /^[A-Za-z0-9_]{1,64}$/.test(s(x.vault_profile_id)) ? s(x.vault_profile_id) : "",
    itemName: clean(x.item_name, 160),
    itemRef: clean(x.item_ref, 256),
    targetHost: clean(x.target_host, 200),
    targetIntegration: clean(x.target_integration, 128),
    env: /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(s(x.env)) ? s(x.env) : "",
    ttlSecs: Math.min(LEASE_MAX_SECS, Math.max(0, ttl)),
    why: clean(x.why, 240),
    vaultState: VAULT.includes(vs) ? vs : "",
    vaultUnlockedUntil: ms(x.vault_unlocked_until),
    leaseId: leaseIdOf(x.lease_id),
    leaseExpiresAt: ms(x.lease_expires_at),
    leaseStatus: LEASE.includes(ls) ? ls : "",
  };
}

export const isSecretLeaseSpec = (spec: unknown): boolean => s(o(spec).kind) === SECRET_LEASE;
export const isSecretLeasePart = (part: unknown): boolean => isSecretLeaseSpec(o(part).spec);

/**
 * Where a lease stands now:
 * - open: `locked` (also with no state said yet, and an unlock that ran out), `unlocking`, `unlocked` (until
 *   `vault_unlocked_until`), or `error`;
 * - answered: `pending` (approved, the hub minting it), `active` (until `lease_expires_at`), `used`, `expired`,
 *   `revoked`, `denied` (a no, or the hub's own denial), or `words` (answered in words, which never grant).
 * An open part reads its vault alone: a lease status left from before (a take-back) never settles it.
 */
export type LeasePhase = "locked" | "unlocking" | "unlocked" | "error" | "pending" | "active" | "used" | "expired" | "revoked" | "denied" | "words";

export function leasePhase(l: Pick<SecretLease, "vaultState" | "vaultUnlockedUntil" | "leaseStatus" | "leaseExpiresAt">, answer: unknown, now: number): LeasePhase {
  const v = s(o(o(answer).value).kind);
  const answered = !!answer && typeof answer === "object";
  if (answered) {
    if (l.leaseStatus === "active") return l.leaseExpiresAt !== null && l.leaseExpiresAt <= now ? "expired" : "active";
    if (l.leaseStatus && l.leaseStatus !== "pending") return l.leaseStatus;
    // `pending` is how the record stamps every lease from the start: it says issuing only once the member said yes.
    return v === "yes" ? "pending" : v === "text" ? "words" : "denied";
  }
  if (l.vaultState === "unlocking") return "unlocking";
  if (l.vaultState === "error") return "error";
  // Unlocked only while its window is open, and only with one: an unlock with no end said is not trusted here.
  if (l.vaultState === "unlocked" && l.vaultUnlockedUntil !== null && l.vaultUnlockedUntil > now) return "unlocked";
  return "locked";
}

/** Whether the one lease can be approved now: the vault unlocked, its window still open. */
export const canApprove = (phase: LeasePhase): boolean => phase === "unlocked";

/** Whether a lease is settled: nothing more is done with it here. */
export const settledPhase = (phase: LeasePhase): boolean => phase === "used" || phase === "expired" || phase === "revoked" || phase === "denied" || phase === "words";

/** Whether a clock runs out while this phase lasts: the unlock's window, or the lease's. */
export function runningUntil(l: Pick<SecretLease, "vaultUnlockedUntil" | "leaseExpiresAt">, phase: LeasePhase): number | null {
  if (phase === "unlocked") return l.vaultUnlockedUntil;
  if (phase === "active") return l.leaseExpiresAt;
  return null;
}

/** A phase, as its chip says it; a fault where it ended without use. */
export function phaseWord(phase: LeasePhase): { word: string; tone: "ok" | "fault" | "quiet" } {
  switch (phase) {
    case "locked":
      return { word: t("inbox.lease.locked"), tone: "quiet" };
    case "unlocking":
      return { word: t("inbox.lease.unlocking"), tone: "quiet" };
    case "unlocked":
      return { word: t("inbox.lease.unlocked"), tone: "ok" };
    case "error":
      return { word: t("inbox.lease.unreachable"), tone: "fault" };
    case "pending":
      return { word: t("inbox.lease.issuing"), tone: "quiet" };
    case "active":
      return { word: t("inbox.lease.active"), tone: "ok" };
    case "used":
      return { word: t("inbox.lease.used"), tone: "ok" };
    case "expired":
      return { word: t("inbox.expired"), tone: "fault" };
    case "revoked":
      return { word: t("inbox.lease.revoked"), tone: "fault" };
    case "denied":
      return { word: t("inbox.lease.denied"), tone: "fault" };
    case "words":
      return { word: t("inbox.inWords"), tone: "quiet" };
  }
}

/** The mark a phase's chip leads with: a lock while the vault is shut, a tick once used; any other is its word alone. */
export const phaseIcon = (phase: LeasePhase): string => (phase === "locked" || phase === "unlocking" ? "i-lock" : phase === "used" ? "i-check" : "");

/** A lease's length, short, to the nearest minute: `45 s`, `15 min`, `1 h` (3599 s too), `1 h 30 min`. */
export function ttlWords(secs: number): string {
  if (secs <= 0) return "";
  if (secs < 60) return `${secs} s`;
  const all = Math.round(secs / 60);
  const h = Math.floor(all / 60);
  const m = all % 60;
  if (!h) return t("inbox.lease.min", { m });
  return m ? t("inbox.lease.hours", { h, m }) : t("inbox.lease.h", { h });
}

/**
 * How this device proves its owner before the vault unlocks:
 * - `checking`: still being read; nothing unlocks yet;
 * - `biometric`: a native shell's Face ID, Touch ID or other biometric (its passcode behind it where the OS offers it);
 * - `passcode`: a native shell with no biometric, but a passcode;
 * - `none`: a native shell with no way to prove its owner at all: it never unlocks;
 * - `session`: a browser or the desktop app. Pill keeps no passkey to check, so the hub's own owner check is the gate
 *   (`verified_via` left out), never a prompt that cannot pass.
 */
export type Verifier = { via: "checking" } | { via: "biometric"; name: string } | { via: "passcode" } | { via: "none" } | { via: "session" };

/**
 * Whether each shell prompts with its own biometric and passcode: the phone and tablet shells do. The desktop app and a
 * browser have none here (the desktop bridge answers no biometric, and says nothing of a passcode), so both are
 * `session`. Every shell is named: a new `PlatformKind` must say which it is before this compiles.
 */
export const NATIVE_SHELLS: Readonly<Record<PlatformKind, boolean>> = { ios: true, android: true, web: false, desktop: false };

/** Whether `kind` is a phone or tablet shell (`NATIVE_SHELLS`); a kind no shell has, never. */
export const isNativeShell = (kind: string): boolean => Object.hasOwn(NATIVE_SHELLS, kind) && NATIVE_SHELLS[kind as PlatformKind];

/** The verifier for what the device said: its shell (`PlatformBridge.kind`), its biometric's name (or none), and whether it has a passcode. */
export function verifierFor(d: { platform: string; biometric: string | null; deviceSecure: boolean }): Verifier {
  if (!isNativeShell(d.platform)) return { via: "session" };
  if (d.biometric) return { via: "biometric", name: d.biometric };
  return d.deviceSecure ? { via: "passcode" } : { via: "none" };
}

export type VerifiedVia = "face_id" | "touch_id" | "biometrics" | "device_passcode";

/** How the unlock says this device proved its owner (`verified_via`, as the hub takes it); none for a browser. */
export function verifiedVia(v: Verifier): VerifiedVia | undefined {
  if (v.via === "passcode") return "device_passcode";
  if (v.via !== "biometric") return undefined;
  return v.name === "Face ID" ? "face_id" : v.name === "Touch ID" ? "touch_id" : "biometrics";
}

/** What pressing Unlock does: prompt the device first (then send), send at once (a browser), or refuse, saying why. */
export type UnlockPlan = { prompt: boolean; via: VerifiedVia | undefined } | { refuse: string };

export function unlockPlan(v: Verifier): UnlockPlan {
  if (v.via === "checking") return { refuse: t("inbox.lease.checking") };
  if (v.via === "none") return { refuse: t("inbox.lease.setPasscode") };
  if (v.via === "session") return { prompt: false, via: undefined };
  return { prompt: true, via: verifiedVia(v) };
}

/** After the device's prompt: send the unlock, or stay refused (never a quieter way in; the next press prompts again). */
export function afterPrompt(plan: UnlockPlan, verified: boolean): { send: true; via: VerifiedVia | undefined } | { send: false; why: string } {
  if ("refuse" in plan) return { send: false, why: plan.refuse };
  if (plan.prompt && !verified) return { send: false, why: t("inbox.lease.notVerified") };
  return { send: true, via: plan.via };
}

/** The unlock button's full name, as the way this device proves its owner says it (its words read `Unlock`). */
export function unlockLabel(v: Verifier): string {
  if (v.via === "biometric") return v.name === "Biometrics" ? t("inbox.lease.biometrics") : t("inbox.lease.unlockWith", { what: v.name });
  if (v.via === "passcode") return t("inbox.lease.withPasscode");
  return t("inbox.lease.unlock");
}

/** The device's own check, as a chip beside the credential on a native shell: `Face ID`, `Passcode`; none elsewhere. */
export function verifierChip(v: Verifier): string {
  if (v.via === "biometric") return v.name === "Biometrics" ? t("inbox.lease.biometricsChip") : v.name;
  if (v.via === "passcode") return t("inbox.lease.passcode");
  return "";
}

/** What is said in place of a vault's unlock where the hub does not offer it (`vault_lease` in `features.ts`). */
export const NOT_OFFERED = (): string => t("inbox.lease.cannot");

/** The vaults whose unlock is a token (`BAO_TOKEN`), not a master password. */
const TOKEN_VAULTS: readonly string[] = ["openbao"];

/** A vault by its own name, where the lease names it by its catalog id; any other as it was given. */
const VAULT_NAMES: Readonly<Record<string, string>> = { bitwarden: "Bitwarden", openbao: "OpenBao" };
export const vaultName = (vaultIntegration: string): string => VAULT_NAMES[vaultIntegration.trim().toLowerCase()] ?? vaultIntegration;

/**
 * The name of the profile a lease draws on, as Settings has it: the row its `vault_profile_id` names, or the vault's only
 * one where it names none. Never the asking thread's own words for it (`vault_profile`): those could name one vault while
 * the credential opens another. Nothing where the row is not known here.
 */
export function vaultProfileName(l: Pick<SecretLease, "vaultIntegration" | "vaultProfileId">, profiles: readonly Record<string, unknown>[]): string {
  const vault = l.vaultIntegration.trim().toLowerCase();
  const own = profiles.filter((p) => s(p.integration_id).toLowerCase() === vault);
  const row = l.vaultProfileId ? own.find((p) => p.id === l.vaultProfileId) : own.length === 1 ? own[0] : undefined;
  return clean(row?.name, 120);
}

/** What the vault is unlocked with, as the field names it: OpenBao's `Unlock token`, else a `Master password`. */
export const credentialWord = (vaultIntegration: string): string => (TOKEN_VAULTS.includes(vaultIntegration.trim().toLowerCase()) ? t("inbox.lease.token") : t("inbox.lease.master"));

/** The longest credential the field takes: a vault's master password or token is never longer. */
export const CREDENTIAL_MAX = 4096;

/** Whether a credential typed can go: anything typed, up to `CREDENTIAL_MAX` (never trimmed: a space may be its own). */
export const credentialReady = (credential: string): boolean => credential.length > 0 && credential.length <= CREDENTIAL_MAX;

/** The chip an open lease part carries: the vault locks again as soon as the one item is fetched. */
export const AUTO_LOCK = (): string => t("inbox.lease.autoLock");

/** Whether the vault stands locked now: anything but an unlock whose end is still ahead. */
export const vaultShut = (l: Pick<SecretLease, "vaultState" | "vaultUnlockedUntil">, now: number): boolean =>
  !(l.vaultState === "unlocked" && l.vaultUnlockedUntil !== null && l.vaultUnlockedUntil > now);

/** What a row in Inbox prints for one: no tick, it is unlocked and approved on its ask. */
export const LEASE_ROW = (): string => t("inbox.lease.row");

/** Its heading where the asker gave no question of their own. */
export const leaseHeading = (l: Pick<SecretLease, "itemName">): string => (l.itemName ? t("inbox.lease.ask", { item: l.itemName }) : t("inbox.lease.askOne"));

/** What a settled one's answer says, in the card's one line. */
export function leaseDoneLine(part: unknown, now = Date.now()): string {
  const p = o(part);
  return phaseWord(leasePhase(readSecretLease(p.spec), p.answer, now)).word;
}
