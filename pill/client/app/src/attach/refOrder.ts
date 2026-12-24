// The order a list keeps while it is looked at: each row where it first came,
// a new one after the rest, so rows never jump under the pointer as their
// live order (`last_at`) changes. Let go once the list closes.

/** `rows` in the order `frozen` holds, every row not in it yet put after the rest, in the order it came. */
export function stableOrder<T>(rows: readonly T[], key: (r: T) => string, frozen: Map<string, number>): T[] {
  for (const r of rows) {
    const k = key(r);
    if (!frozen.has(k)) frozen.set(k, frozen.size);
  }
  return [...rows].sort((a, b) => frozen.get(key(a))! - frozen.get(key(b))!);
}
