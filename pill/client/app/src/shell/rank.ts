// Ranks as the record keeps them (`crates/proto/src/rank.rs`): six base-62
// digits, then an optional fraction that makes room between two neighbours.
// They compare as plain strings. The client makes one when a row is dropped
// between two others (`project.rank`).

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const WHOLE = 6;
const WHOLE_MAX = 62 ** WHOLE - 1;

function digit(c: string | undefined): number | null {
  if (c === undefined) return null;
  const at = DIGITS.indexOf(c);
  return at < 0 ? null : at;
}

function wholeOf(text: string): number {
  let n = 0;
  for (const c of text.slice(0, WHOLE)) n = n * 62 + (digit(c) ?? 0);
  return n;
}

function wholeText(value: number): string {
  let out = "";
  for (let i = 0; i < WHOLE; i++) {
    out = DIGITS[value % 62]! + out;
    value = Math.floor(value / 62);
  }
  return out;
}

/** A fraction strictly between `a` and `b`: `a` may be empty (zero), `b` of null is one. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let same = 0;
    while (same < b.length && (a[same] ?? "0") === b[same]) same++;
    if (same > 0) {
      const restB = b.slice(same);
      return b.slice(0, same) + midpoint(a.slice(same), restB ? restB : null);
    }
  }
  const low = digit(a[0]) ?? 0;
  const high = b !== null ? (digit(b[0]) ?? 62) : 62;
  if (high > low + 1) return DIGITS[Math.floor((low + high) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[low]! + midpoint(a.slice(1), null);
}

/** Whether a text is a rank the record takes. */
export function isRank(text: unknown): text is string {
  return typeof text === "string" && text.length >= WHOLE && [...text].every((c) => digit(c) !== null) && (text.length === WHOLE || !text.endsWith("0"));
}

/** The rank of the first row of an empty list. */
export function firstRank(): string {
  return wholeText(Math.floor(WHOLE_MAX / 2));
}

/** A rank that sorts after `a` and before `b`; either may be open. If `a` is not before `b`, `b` is ignored. */
export function rankBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) b = null;
  if (a === null && b === null) return firstRank();
  if (a !== null && b === null) {
    const whole = wholeOf(a);
    return whole < WHOLE_MAX ? wholeText(whole + 1) : wholeText(whole) + midpoint(a.slice(WHOLE), null);
  }
  if (a === null && b !== null) {
    const whole = wholeOf(b);
    if (whole > 0) return wholeText(whole - 1);
    const frac = b.slice(WHOLE);
    return frac ? wholeText(0) + midpoint("", frac) : b;
  }
  const [aw, bw] = [wholeOf(a!), wholeOf(b!)];
  if (aw === bw) return wholeText(aw) + midpoint(a!.slice(WHOLE), b!.slice(WHOLE));
  if (bw - aw > 1) return wholeText(aw + Math.floor((bw - aw) / 2));
  return wholeText(aw) + midpoint(a!.slice(WHOLE), null);
}

/**
 * The rank a row takes when it is dropped at `to` (an index into `order`, the list as shown without it moved):
 * between its new neighbours, each read with `rankOf`. Neighbours with no rank count as open.
 */
export function rankAt(order: string[], moving: string, to: number, rankOf: (id: string) => string | null): string {
  const rest = order.filter((id) => id !== moving);
  const at = Math.max(0, Math.min(to, rest.length));
  const before = at > 0 ? rankOf(rest[at - 1]!) : null;
  const after = at < rest.length ? rankOf(rest[at]!) : null;
  return rankBetween(before && isRank(before) ? before : null, after && isRank(after) ? after : null);
}
