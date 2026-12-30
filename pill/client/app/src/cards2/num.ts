// A card's figures in digits: how many decimals, whose sign, how large. Pure and alone, with no words of the app's and
// nothing of its page, as a mini-app's card kit (`kit/kit.ts`) is built from it.

export interface Num {
  value: number;
  currency: string;
  unit: string;
  decimals: number;
  /** What its card's words write each number in ("M", "k"), set against the digits: `AED 0.8M`. */
  scale?: string;
}
/** A number with thousands separators: `decimals`, or 0 from 1,000 up, 2 from 1 up, 4 below (the templates' `grouped`). */
export function grouped(v: number, decimals: number | null = null): string {
  const a = Math.abs(v);
  const dec = decimals ?? (a >= 1000 ? 0 : a >= 1 ? 2 : 4);
  const digits = a.toFixed(dec);
  const [int, frac] = digits.split(".") as [string, string | undefined];
  const withCommas = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const neg = v < 0 && /[1-9]/.test(digits);
  return `${neg ? "-" : ""}${withCommas}${frac !== undefined ? `.${frac}` : ""}`;
}

export const isDecimals = (n: number | null): n is number => n !== null && Number.isInteger(n) && n >= 0 && n <= 8;
/** How many decimals a value needs to be written whole, to `most`. */
function needs(v: number, most: number): number {
  let k = 0;
  while (k < most && Number(v.toFixed(k)) !== v) k++;
  return k;
}
/**
 * How many decimals a block's figures keep, one number for them all: as asked, else as many as its lead figure and every
 * value beside it (`rest`) need, no more than `grouped` gives a figure of its size. So a whole lead never rounds the low
 * under it, and none is written as nothing when it is something. Money is in whole units or in hundredths.
 */
export function decimalsFor(lead: number, rest: readonly number[], asked: number | null, currency = ""): number {
  if (isDecimals(asked)) return asked;
  const broken = [lead, ...rest].filter((v) => Number.isFinite(v) && !Number.isInteger(v));
  if (!broken.length) return 0;
  const size = Math.abs(lead);
  let most = size >= 1000 ? 0 : size >= 1 || lead === 0 ? 2 : 4;
  if (broken.some((v) => Math.abs(v) < 1000)) most = Math.max(most, 2);
  if (broken.some((v) => Number(v.toFixed(most)) === 0)) most = 4;
  const need = Math.max(...broken.map((v) => needs(v, most)));
  return currency ? Math.min(most, Math.max(2, need)) : need;
}
const SIGN: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", INR: "₹" };
/** A currency's sign, set against the figure, or its code, set apart from it. */
export const signOf = (currency: string): { sign: string; code: string } => (Object.hasOwn(SIGN, currency) ? { sign: SIGN[currency]!, code: "" } : { sign: "", code: currency });
/** The currency whose sign leads the words ("$1.2M", "-€3"), "" for none: said with none, their line's points have it too. */
export const ledBy = (words: string): string => Object.keys(SIGN).find((c) => words.replace(/^[-\u2212]/, "").startsWith(SIGN[c]!)) ?? "";
/** From here up a figure is written as a power of ten: its digits are past what a number holds, and past any card. */
export const HUGE = 1e15;
const POWER = new Intl.NumberFormat("en-US", { notation: "scientific", maximumFractionDigits: 2 });
/** A figure's size in digits: grouped, or a power of ten (`1.5E18`) once it is `HUGE`. */
export const digits = (v: number, decimals: number): string => (Math.abs(v) >= HUGE ? POWER.format(Math.abs(v)) : grouped(Math.abs(v), decimals));
/** A figure in words, as its card writes it: `AED 22.85`, `$1,250`, `81.4 kg`. */
export const said = (n: Num, v = n.value): string => {
  const { sign, code } = signOf(n.currency);
  return `${code ? `${code} ` : ""}${v < 0 ? "\u2212" : ""}${sign}${digits(v, n.decimals)}${n.scale ?? ""}${n.unit ? (n.unit === "%" ? "%" : ` ${n.unit}`) : ""}`;
};
/** How wide a figure is drawn, a little over: its digits and what stands between them and its small words, in its own ems
 *  (`big`); and those words, its code and unit, in theirs (`small`), as they stop shrinking at 11px and it does not. */
export function ems(at: { code: string; text: string; unit: string }): { big: number; small: number } {
  const wide = [...at.text].reduce((w, c) => w + (/[.,:' ]/.test(c) ? 0.3 : /[MW@%]/.test(c) ? 0.98 : /[A-Zmw]/.test(c) ? 0.8 : c > "\u2e7f" ? 1.05 : 0.64), 0);
  const words = (t: string) => [...t].slice(0, 8).reduce((w, c) => w + (/[MW@%]/.test(c) ? 0.95 : /[A-Zmw]/.test(c) ? 0.76 : c > "\u2e7f" ? 1.05 : 0.6), 0);
  return { big: wide + (at.code ? 0.2 : 0) + (at.unit ? 0.16 : 0), small: words(at.code) + words(at.unit) };
}
