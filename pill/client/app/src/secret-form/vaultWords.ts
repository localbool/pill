// The Vault password's few words and checks (VP-2; wiki `security/vault-password-unlock`), shared by Settings, an ask's
// part and the `secrets.pill.link` form: what a new password must be, what a refusal means, what an item is unlocked for.
// Pure: a password is read here to be checked and never kept.

import type { VaultUnlockAction } from "@pill/sync/frames";
import { currencyCode, minorWords } from "../asks/currency";
import { sayVault } from "./early";
import { say } from "./say";
import type { Word } from "./say";

export { vaultRefusal } from "./early";
export type { Refusal } from "./early";

/** What a Vault password is, as the hub has it (`vault_lock.rs`): in bytes. */
export const PASSWORD_LEAST = 8;
export const PASSWORD_MOST = 1024;

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** What is wrong with a new password; "" when it can be sent. Never trimmed: its spaces are its own. */
export function newPasswordProblem(password: string): string {
  if (!password.trim()) return say("problem.required");
  if (bytes(password) < PASSWORD_LEAST) return sayVault("problem.atLeast", { n: String(PASSWORD_LEAST) });
  if (bytes(password) > PASSWORD_MOST) return say("problem.tooLong");
  return "";
}

/** What is wrong with the password typed again. */
export const confirmProblem = (password: string, again: string): string => (!again ? say("problem.required") : again === password ? "" : say("problem.noMatch"));

/** What an item is unlocked for, as its chip says it; none for `use`, which says nothing more. */
const ACTIONS: Readonly<Record<VaultUnlockAction, Word | null>> = {
  card_fill: "action.fillCard",
  login_fill: "action.signIn",
  totp: "action.code",
  secret_env: "action.job",
  use: null,
};
export function actionWords(action: unknown): string {
  const word = typeof action === "string" && Object.hasOwn(ACTIONS, action) ? ACTIONS[action as VaultUnlockAction] : null;
  return word ? say(word) : "";
}

/**
 * What saying yes to a vault card saved on file risks: in English word for word as the hub has it
 * (`pill_proto::vault::CARD_SAVE_RISK`). It takes no name on purpose: a merchant's is the asker's to write, and one could
 * turn the sentence into its opposite.
 */
export const cardSaveRisk = (): string => say("unlock.cardSaveRisk");

/** What a name's words are written as where not in lower case: initials, and names with a case of their own. */
const WRITTEN: Readonly<Record<string, string>> = Object.fromEntries(
  ["API", "AWS", "CI", "DB", "DNS", "GCP", "ID", "IMAP", "OTP", "PIN", "SMTP", "SSH", "SSO", "TLS", "URL", "VPN", "GitHub", "GitLab", "LinkedIn", "OpenAI", "PayPal", "YouTube"].map((w) => [w.toUpperCase(), w]),
);

/**
 * A vault item's name as a title, where its own label is not known (a shut vault says none): `SUPPLIER_LOGIN` reads
 * "Supplier login". Only a name all in capitals with underscores is one no person wrote for people; any other stays as it is.
 */
export function itemTitle(name: string): string {
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(name)) return name;
  return name
    .split("_")
    .map((w, i) => (Object.hasOwn(WRITTEN, w) ? WRITTEN[w]! : i ? w.toLowerCase() : w[0]! + w.slice(1).toLowerCase()))
    .join(" ");
}

/**
 * How many tries a link has left, as last told: by the hub's answer to a try (`said`; undefined before any), else by the
 * spec the form came with (`first`). An answer that tells none (the hub could not read its count) leaves it unknown: that
 * try may have been counted, so no number from before it is right.
 */
export const triesLeft = (said: number | null | undefined, first: number | null | undefined): number | null => (said === undefined ? first : said) ?? null;

/** How many tries a link has left. */
export const triesWords = (left: number): string => say(left === 1 ? "tries.one" : "tries.many", { n: String(left) });

/**
 * An amount in minor units with its currency: `$12.50`; none without both. A currency is a code of 3 to 5 letters, as the
 * hub takes it (`SpendLink::currency_ok`): any other words are never drawn, the figure standing alone.
 */
export function moneyWords(amount: unknown, currency: unknown): string {
  if (typeof amount !== "number" || typeof currency !== "string" || !currency.trim()) return "";
  return minorWords(amount, currencyCode(currency));
}

/** A recovery key's groups (`PRK1-XXXX-…`), for a line that breaks between them alone. */
export const keyGroups = (key: string): string[] => key.split("-").filter(Boolean);
