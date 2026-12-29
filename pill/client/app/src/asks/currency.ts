// How many of a currency's digits are its minor unit's (ISO 4217): the hub's own table
// (`crates/proto/src/currency.rs` `minor_digits`), which an approval's amounts are compared by.
// `Intl` has another count for some (it draws IQD, HUF and IDR with none), so a card drawn by it would show another amount
// than the one approved. `test/ask-currency.test.mjs` holds the two tables together. Pure.

const NONE = ["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"];
const THREE = ["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"];
const FOUR = ["CLF", "UYW"];

export function minorDigits(currency: string): number {
  const code = currency.trim().toUpperCase();
  return NONE.includes(code) ? 0 : THREE.includes(code) ? 3 : FOUR.includes(code) ? 4 : 2;
}

/** The longest currency the hub keeps, the spaces round its code too (`SPEND_CURRENCY_MOST`). */
const CODE_MOST = 8;

/** A currency's code in capitals, taken as the hub takes one (`SpendLink::currency_ok`): 3 to 5 letters, a few plain spaces
 *  round them, 8 characters in all; "" for anything else (a tab, a line break, words), so an ask kept from before that check,
 *  or by an older hub, never has it drawn as part of its amount. */
export function currencyCode(v: unknown): string {
  return typeof v === "string" && v.length <= CODE_MOST && /^ *[A-Za-z]{3,5} *$/.test(v) ? v.trim().toUpperCase() : "";
}

/** An amount in minor units as the hub writes it in words (`crates/proto/src/currency.rs` `minor_decimal`): `25.00`,
 *  `5000`, `1.250`; "" for one that is no whole number above zero. */
export function minorDecimal(amount: number, currency: string): string {
  if (!Number.isSafeInteger(amount) || amount <= 0) return "";
  const digits = minorDigits(currency);
  const figures = String(amount).padStart(digits + 1, "0");
  return digits ? `${figures.slice(0, -digits)}.${figures.slice(-digits)}` : figures;
}

/** An amount in minor units, in its currency: `$25.00`. With no currency, the figure alone. */
export function minorWords(amount: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const digits = minorDigits(code);
  const major = amount / 10 ** digits;
  if (!code) return major.toFixed(digits);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(major);
  } catch {
    return `${major.toFixed(digits)} ${code}`;
  }
}
