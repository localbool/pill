// Stripe Link, first class (waves/active #21325): the words and shapes the wallet and the sign-in's scope switches are
// drawn from. Pure: no page, no hub, so the unit tests read every rule here.
//
// - Scope: the manifest's three ways in (`payments`, `payments_insights`, `insights`) are two switches, Agentic payments
//   and Financial insights, one way for each pair that is on. Both off is no way in, so the last one on stays on.
// - The wallet (`integration.wallet_list`): what the hub answers is read defensively and kept to what a row draws. A
//   card is its brand, its last four digits and its expiry, never more: a value that looks like a card number or a
//   security code anywhere in the answer is dropped, whatever field carries it.
// - No card routing (ask_01MAEVZ66A72XBWT3GDZJCTFD4): Settings gives access alone; which account and card a project
//   pays with belongs in its wiki and rules.

import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

export const LINK_ID = "stripe-link";
/** The wallet's own page, opened outside Pill. */
export const LINK_WALLET_URL = "https://app.link.com";

// ------------------------------------------------------------------ scope (the sign-in's switches)

export type LinkWay = "payments" | "payments_insights" | "insights";
export const LINK_WAYS: readonly LinkWay[] = ["payments", "payments_insights", "insights"];

/** Whether an entry's ways in are Link's three scopes, and nothing else: then they are drawn as two switches. */
export function isLinkScoped(ways: ReadonlyArray<{ id?: string }> | null | undefined): boolean {
  if (!ways || ways.length !== LINK_WAYS.length) return false;
  const ids = new Set(ways.map((w) => w.id ?? ""));
  return LINK_WAYS.every((w) => ids.has(w));
}

/** The two switches a way in stands for. An unknown way reads as payments alone, the narrowest that pays. */
export function scopesOf(way: string | undefined): { payments: boolean; insights: boolean } {
  if (way === "payments_insights") return { payments: true, insights: true };
  if (way === "insights") return { payments: false, insights: true };
  return { payments: true, insights: false };
}

/** The way in two switches stand for; none when both are off (never sent). */
export function wayOf(payments: boolean, insights: boolean): LinkWay | null {
  if (payments && insights) return "payments_insights";
  if (payments) return "payments";
  if (insights) return "insights";
  return null;
}

/** One switch flipped: the way in it gives, or the same way when the flip would turn both off. */
export function flipScope(way: string | undefined, which: "payments" | "insights", on: boolean): LinkWay {
  const now = scopesOf(way);
  const next = { ...now, [which]: on };
  return wayOf(next.payments, next.insights) ?? (wayOf(now.payments, now.insights) as LinkWay);
}

/** Whether a switch may be turned off now: never the last one on. */
export const canTurnOff = (way: string | undefined, which: "payments" | "insights"): boolean => {
  const s = scopesOf(way);
  return which === "payments" ? s.insights : s.payments;
};

/** A Link account's scope, as chips. */
export function scopeChips(way: string | undefined): string[] {
  const s = scopesOf(way);
  return [s.payments ? t("settingsInline.stripeLinkWallet.agenticPayments") : "", s.insights ? t("settingsInline.stripeLinkWallet.financialInsights") : ""].filter(Boolean);
}

// ------------------------------------------------------------------ the wallet

export type MethodKind = "card" | "bank_account" | "link_balance";
export type WalletStatus = "ok" | "offline" | "expired" | "locked" | "permission_revoked" | "error";

/** A payment method, as a row draws it: never a card number or a security code. */
export interface PaymentMethod {
  id: string;
  kind: MethodKind;
  brand?: string;
  last4?: string;
  exp_month?: number;
  exp_year?: number;
  bank_name?: string;
  account_type?: string;
  nickname?: string;
  is_default: boolean;
  /** Minor units. */
  balance_amount?: number;
  balance_currency?: string;
  status?: string;
}

/** One Link account's wallet, as `integration.wallet_list` answers it. */
export interface WalletProfile {
  profile_id: string;
  slug: string;
  name: string;
  account_label: string;
  auth_state: string;
  provider: string;
  status: WalletStatus;
  error?: string;
  wallet_url: string;
  payment_methods: PaymentMethod[];
}

const s = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const a = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const int = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : typeof v === "string" && /^-?\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : undefined);

/** A run of 12 to 19 digits (spaces or dashes between them allowed): a card number, never shown. */
const PAN = /(?:\d[ -]?){12,18}\d/;
/** Text kept on a row: trimmed, one line, no control characters, no card number, at most `most` characters. */
export function safeText(v: unknown, most = 80): string {
  const t = s(v)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || PAN.test(t)) return "";
  return t.length > most ? `${t.slice(0, most - 1)}…` : t;
}

/** A payment method's id as the hub may be sent it back: Link's own id, letters, digits, `_` and `-`, never a flag. */
export const methodIdOk = (id: string): boolean => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(id);

const KINDS: readonly MethodKind[] = ["card", "bank_account", "link_balance"];

/** One payment method from the hub's answer, or none where it is not one a row can draw. */
export function readMethod(raw: unknown): PaymentMethod | null {
  const r = o(raw);
  const id = s(r.id).trim();
  if (!methodIdOk(id)) return null;
  const k = s(r.kind ?? r.type).trim();
  const kind: MethodKind = (KINDS as readonly string[]).includes(k) ? (k as MethodKind) : k === "bank" ? "bank_account" : k === "balance" ? "link_balance" : "card";
  const last4 = s(r.last4).trim();
  const m = int(r.exp_month);
  const y = int(r.exp_year);
  const amount = int(r.balance_amount);
  const currency = s(r.balance_currency).trim().toUpperCase();
  return {
    id,
    kind,
    ...(safeText(r.brand, 24) ? { brand: safeText(r.brand, 24) } : {}),
    ...(/^\d{4}$/.test(last4) ? { last4 } : {}),
    ...(m !== undefined && m >= 1 && m <= 12 ? { exp_month: m } : {}),
    ...(y !== undefined && y >= 2000 && y <= 2200 ? { exp_year: y } : {}),
    ...(safeText(r.bank_name, 40) ? { bank_name: safeText(r.bank_name, 40) } : {}),
    ...(safeText(r.account_type, 24) ? { account_type: safeText(r.account_type, 24) } : {}),
    ...(safeText(r.nickname) ? { nickname: safeText(r.nickname) } : {}),
    is_default: r.is_default === true,
    ...(amount !== undefined ? { balance_amount: amount } : {}),
    ...(/^[A-Z]{3}$/.test(currency) ? { balance_currency: currency } : {}),
    ...(safeText(r.status, 24) ? { status: safeText(r.status, 24) } : {}),
  };
}

const STATUSES: readonly WalletStatus[] = ["ok", "offline", "expired", "locked", "permission_revoked", "error"];

/** `integration.wallet_list`'s answer, every Link account in it, each method checked; https alone for its page. */
export function readWallet(raw: unknown): WalletProfile[] {
  return a(o(raw).profiles)
    .map((p) => {
      const r = o(p);
      const id = s(r.profile_id).trim();
      if (!id) return null;
      const status = s(r.status) as WalletStatus;
      const url = s(r.wallet_url).trim();
      return {
        profile_id: id,
        slug: safeText(r.slug, 64),
        name: safeText(r.name) || t("settingsInline.stripeLink.linkAccount"),
        account_label: safeText(r.account_label),
        auth_state: s(r.auth_state),
        provider: s(r.provider),
        status: STATUSES.includes(status) ? status : "error",
        ...(safeText(r.error, 200) ? { error: safeText(r.error, 200) } : {}),
        wallet_url: /^https:\/\//i.test(url) ? url : LINK_WALLET_URL,
        payment_methods: a(r.payment_methods)
          .map(readMethod)
          .filter((m): m is PaymentMethod => !!m),
      } satisfies WalletProfile;
    })
    .filter((p): p is WalletProfile => !!p);
}

/** The default first, then cards, bank accounts and the Link balance, each in the hub's order. */
export function sortMethods(ms: readonly PaymentMethod[]): PaymentMethod[] {
  const rank = (m: PaymentMethod) => (m.is_default ? 0 : 1 + KINDS.indexOf(m.kind));
  return ms
    .map((m, i) => ({ m, i }))
    .sort((x, y) => rank(x.m) - rank(y.m) || x.i - y.i)
    .map((x) => x.m);
}

/** `•••• 4242`. */
export const mask = (last4: string | undefined): string => (last4 && /^\d{4}$/.test(last4) ? `•••• ${last4}` : "");

/** `MM/YY`. */
export function expiry(month: number | undefined, year: number | undefined): string {
  if (!month || !year) return "";
  return `${String(month).padStart(2, "0")}/${String(year % 100).padStart(2, "0")}`;
}

/** A bank account's type: Checking, Savings, else its own word. */
export function accountType(one: string | undefined): string {
  const w = (one ?? "").trim().toLowerCase();
  if (!w) return "";
  if (w === "checking" || w === "current") return t("settingsInline.stripeLink.checking");
  if (w === "savings" || w === "saving") return t("settingsInline.stripeLink.savings");
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** A balance in minor units, with its code: `$12.34 USD`. */
export function balance(amount: number | undefined, currency: string | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "";
  const code = (currency ?? "USD").trim().toUpperCase() || "USD";
  try {
    const f = new Intl.NumberFormat("en-US", { style: "currency", currency: code });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return `${f.format(amount / 10 ** digits)} ${code}`;
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`;
  }
}

const BRANDS: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", american_express: "American Express", discover: "Discover", jcb: "JCB", diners: "Diners Club", diners_club: "Diners Club", unionpay: "UnionPay" };

/** What a method is: its card's brand, its bank, or Link Balance. */
export function methodName(m: PaymentMethod): string {
  if (m.kind === "link_balance") return t("settingsInline.stripeLink.linkBalance");
  if (m.kind === "bank_account") return m.bank_name || t("settingsInline.stripeLink.bankAccount");
  const b = (m.brand ?? "").trim();
  return BRANDS[b.toLowerCase().replace(/[\s-]+/g, "_")] ?? (b ? b.charAt(0).toUpperCase() + b.slice(1) : t("settingsInline.vaultList.card"));
}

/** Its second fact: a card's expiry, a bank account's type, the balance. */
export function methodDetail(m: PaymentMethod): string {
  if (m.kind === "card") return expiry(m.exp_month, m.exp_year);
  if (m.kind === "bank_account") return accountType(m.account_type);
  return balance(m.balance_amount, m.balance_currency);
}

/** A method as a route names it: `Visa •••• 4242`, `Chase •••• 6789`, `Link Balance`. Never a whole number. */
export function methodLabel(m: PaymentMethod): string {
  return [methodName(m), mask(m.last4)].filter(Boolean).join(" ");
}

/** A nickname as it may be saved, or why not (empty clears it). */
export function nicknameCheck(raw: string): { ok: true; value: string } | { ok: false; why: string } {
  const v = raw.trim();
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, why: t("settingsInline.stripeLink.noLineBreaksControlCharacters") };
  if (v.length > 80) return { ok: false, why: t("settingsInline.stripeLink.n80CharactersMost") };
  if (PAN.test(v)) return { ok: false, why: t("settingsInline.stripeLink.noCardNumbers") };
  return { ok: true, value: v };
}

/** A Link account's state, as one chip. */
export function walletStatusWord(p: Pick<WalletProfile, "status">): { word: string; fault: boolean } {
  switch (p.status) {
    case "ok":
      return { word: t("settingsInline.devices.signed"), fault: false };
    case "offline":
      return { word: t("settingsInline.stripeLink.machineOffline"), fault: true };
    case "expired":
      return { word: t("settingsInline.deviceConnections.signedOut"), fault: true };
    case "locked":
      return { word: t("settingsInline.vaultLockParts.vaultLocked"), fault: true };
    case "permission_revoked":
      return { word: t("settingsInline.stripeLink.permissionRevoked"), fault: true };
    default:
      return { word: t("settingsInline.skills.notRead"), fault: true };
  }
}

/**
 * A Link account's way back, where the member has one: signed out or its session locked, a new sign-in (Link's own
 * phrase flow, which no vault gates); its machine's permission taken back, allowed again (as Profile words it). Each
 * opens the sign-in sheet for that account.
 */
export function walletFix(p: Pick<WalletProfile, "status">): string | null {
  switch (p.status) {
    case "expired":
    case "locked":
      return t("settingsInline.deviceConnections.signAgain");
    case "permission_revoked":
      return t("settingsInline.setupSheet.allowAgain2");
    default:
      return null;
  }
}

/** Counts, as tokens: `2 cards`, `1 bank account`, `1 balance`. */
export function methodCounts(ms: readonly PaymentMethod[]): string[] {
  const n = (k: MethodKind) => ms.filter((m) => m.kind === k).length;
  const cards = n("card");
  const banks = n("bank_account");
  const balances = n("link_balance");
  return [
    cards ? t(cards === 1 ? "settingsInline.stripeLink.cards.one" : "settingsInline.stripeLink.cards.many", { n: cards }) : "",
    banks ? t(banks === 1 ? "settingsInline.stripeLink.banks.one" : "settingsInline.stripeLink.banks.many", { n: banks }) : "",
    balances ? t(balances === 1 ? "settingsInline.stripeLink.balances.one" : "settingsInline.stripeLink.balances.many", { n: balances }) : "",
  ].filter(Boolean);
}
