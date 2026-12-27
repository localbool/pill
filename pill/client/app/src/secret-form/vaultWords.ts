// The Vault password's few words and checks (VP-2; wiki `security/vault-password-unlock`), shared by Settings, an ask's
// part and the `secrets.pill.link` form: what a new password must be, what a refusal means, what an item is unlocked for.
// Pure: a password is read here to be checked and never kept.

import type { VaultUnlockAction } from "@pill/sync/frames";
import { minorWords } from "../asks/currency";

/** What a Vault password is, as the hub has it (`vault_lock.rs`): in bytes. */
export const PASSWORD_LEAST = 8;
export const PASSWORD_MOST = 1024;

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** What is wrong with a new password; "" when it can be sent. Never trimmed: its spaces are its own. */
export function newPasswordProblem(password: string): string {
  if (!password.trim()) return "Required";
  if (bytes(password) < PASSWORD_LEAST) return `At least ${PASSWORD_LEAST} characters`;
  if (bytes(password) > PASSWORD_MOST) return "Too long";
  return "";
}

/** What is wrong with the password typed again. */
export const confirmProblem = (password: string, again: string): string => (!again ? "Required" : again === password ? "" : "Passwords don't match");

/**
 * Why an unlock was refused, from the hub's own words (`vault_unlock.rs`, `secret_intake.rs`):
 * - `wrong`: not the password, or not the recovery key; another try may be right;
 * - `wait`: too many wrong ones, for the seconds said; or too many tries from here with links that are good no more, which
 *   says nothing of this one;
 * - `spent`: a link's last try is used;
 * - `app`: the owner unlocks in the app alone;
 * - `changed`: what was asked was answered, withdrawn or rewritten since;
 * - `off`: no Vault password is on (turned off elsewhere);
 * - `other`: anything else.
 */
export type Refusal = { why: "wrong" | "wait" | "spent" | "app" | "changed" | "off" | "other"; words: string };

export function vaultRefusal(reason: unknown): Refusal {
  const r = typeof reason === "string" ? reason : "";
  if (/link is used up/i.test(r)) return { why: "spent", words: "No tries left" };
  if (/not the recovery key/i.test(r)) return { why: "wrong", words: "Wrong recovery key" };
  if (/not the vault password/i.test(r)) return { why: "wrong", words: "Wrong password" };
  const wait = /try again in (\d+) seconds?/i.exec(r);
  if (wait) return { why: "wait", words: `Too many tries. Try again in ${wait[1]} s` };
  if (/too many tries with links/i.test(r)) return { why: "wait", words: "Too many tries. Try again in a minute" };
  if (/inbox alone/i.test(r)) return { why: "app", words: "Unlock it in Inbox" };
  if (/no vault password is on/i.test(r)) return { why: "off", words: "Vault password is off" };
  if (/changed since|no open (ask|part)|answered, withdrawn/i.test(r)) return { why: "changed", words: "This request changed" };
  return { why: "other", words: "" };
}

/** What an item is unlocked for, as its chip says it; none for `use`, which says nothing more. */
export const ACTION_WORDS: Readonly<Record<VaultUnlockAction, string>> = {
  card_fill: "Fill card",
  login_fill: "Sign in",
  totp: "One-time code",
  secret_env: "Give to a job",
  use: "",
};
export const actionWords = (action: unknown): string => (typeof action === "string" && Object.hasOwn(ACTION_WORDS, action) ? ACTION_WORDS[action as VaultUnlockAction] : "");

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

/** How many tries a link has left. */
export const triesWords = (left: number): string => `${left} ${left === 1 ? "try" : "tries"} left`;

/**
 * An amount in minor units with its currency: `$12.50`; none without both. A currency is a code of 3 to 5 letters, as the
 * hub takes it (`SpendLink::currency_ok`): any other words are never drawn, the figure standing alone.
 */
export function moneyWords(amount: unknown, currency: unknown): string {
  const code = typeof currency === "string" ? currency.trim() : "";
  if (typeof amount !== "number" || !code) return "";
  return minorWords(amount, /^[A-Za-z]{3,5}$/.test(code) ? code : "");
}

/** A recovery key's groups (`PRK1-XXXX-…`), for a line that breaks between them alone. */
export const keyGroups = (key: string): string[] => key.split("-").filter(Boolean);
