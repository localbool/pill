// One rounding for every figure Usage shows (UX-13). The figure at the top is the hub's own total, rounded to whole cents
// once, whatever the grouping on show; the breakdown's rows are then shared out to exactly those cents (largest
// remainder), and the chart's lanes take the rows' cents. The figure, the chart's key and the breakdown's foot then never
// disagree by a cent ($76.21 over $76.23), and changing Group by never moves the figure.

/** Whole cents of a dollar value, rounded half away from zero (1.005 is 101, never 100 from float drift). */
export function toCents(usd: number): number {
  if (!Number.isFinite(usd)) return 0;
  const c = Math.round(Math.abs(usd) * 100 + 1e-7);
  return usd < 0 ? -c : c;
}

/** Dollars of whole cents. */
export const fromCents = (c: number): number => c / 100;

/** Dollar values summed as whole cents: each rounded once, then added. */
export function sumCents(values: readonly number[]): number {
  return fromCents(values.reduce((t, v) => t + toCents(v), 0));
}

/** A breakdown row: its value (dollars) at `6`. Typed loosely so a test needs no sync package. */
type ValueRow = { readonly [i: number]: number; 6: number };

/** The rows with each value rounded to whole cents, and their sum: the one total the screen says. */
export function centRows<R extends ValueRow>(rows: readonly R[]): { rows: R[]; total: number } {
  const out = rows.map((r) => {
    const copy = (Array.isArray(r) ? (r as unknown as number[]).slice() : { ...r }) as unknown as R;
    (copy as { 6: number })[6] = fromCents(toCents(r[6]));
    return copy;
  });
  return { rows: out, total: sumCents(out.map((r) => r[6])) };
}

/**
 * Whole cents for each value, summing to exactly `totalCents` (largest remainder): each value starts at its cents
 * rounded down, and the cents still owed go one at a time to the largest remainders (ties: the earlier value). While the
 * values add up to the total within a cent each, as the hub's breakdown does its own total, every value lands within a
 * cent of its own rounding. Values that miss the total by more still sum to it: the owed cents go round again.
 */
export function reconcileCents(values: readonly number[], totalCents: number): number[] {
  const exact = values.map((v) => (Number.isFinite(v) ? v * 100 : 0));
  const out = exact.map((e) => Math.floor(e + 1e-7));
  if (!out.length) return out;
  // Remainders quantized to a millionth of a cent before they are compared: float noise (0.1 + 0.2) never decides
  // which of two equal remainders takes a cent, and a whole cent (a remainder of ~1e-12) is a remainder of 0.
  const rem = exact.map((e, i) => Math.round((e - out[i]!) * 1e6));
  let left = Math.round(totalCents) - out.reduce((t, c) => t + c, 0);
  if (left === 0) return out;
  const order = exact.map((_, i) => i).sort((a, b) => (left > 0 ? rem[b]! - rem[a]! : rem[a]! - rem[b]!) || a - b);
  // Never below nothing while cents are taken back, unless nothing else can give.
  const most = (order.length + 1) * (Math.abs(left) + 1);
  for (let k = 0; left !== 0 && k < most; k++) {
    const i = order[k % order.length]!;
    if (left > 0) {
      out[i] = out[i]! + 1;
      left--;
    } else if (out[i]! > 0 || out.every((c) => c <= 0)) {
      out[i] = out[i]! - 1;
      left++;
    }
  }
  return out;
}

/** The rows with each value shared out of `totalCents` (`reconcileCents`), and that total in dollars: the one total the
 * screen says, whichever grouping the rows are. */
export function reconcileRows<R extends ValueRow>(rows: readonly R[], totalCents: number): { rows: R[]; total: number } {
  const cents = reconcileCents(rows.map((r) => r[6]), totalCents);
  const out = rows.map((r, i) => {
    const copy = (Array.isArray(r) ? (r as unknown as number[]).slice() : { ...r }) as unknown as R;
    (copy as { 6: number })[6] = fromCents(cents[i]!);
    return copy;
  });
  return { rows: out, total: fromCents(Math.round(totalCents)) };
}

/** A chart lane: the group ids it stands for (`other`: whatever the named ones are not). */
type LaneKeys = { key: string; keys: readonly string[]; total: number };

/**
 * The chart's lanes in dollars, each lane's total taken from the same cents as the breakdown: a named lane is its
 * groups' rounded values, the `other` lane is the total less the named ones. Their sum is the total to the cent.
 */
export function centLanes<L extends LaneKeys>(lanes: readonly L[], rows: readonly ValueRow[], total: number): L[] {
  const byId = new Map<string, number>(rows.map((r): [string, number] => [String(r[0]), toCents(r[6])]));
  const named = (l: L) => l.keys.every((k) => k !== "other" && byId.has(k));
  const sums = lanes.map((l) => (named(l) ? l.keys.reduce((t, k) => t + (byId.get(k) ?? 0), 0) : null));
  const rest = toCents(total) - sums.reduce<number>((t, s) => t + (s ?? 0), 0);
  const open = sums.filter((s) => s === null).length;
  return lanes.map((l, i) => ({ ...l, total: fromCents(sums[i] ?? (open === 1 ? Math.max(0, rest) : toCents(l.total))) }));
}
