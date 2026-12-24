// Row heights summed in O(log n): the offset of any row, and the row at any
// offset, for a list of tens of thousands of messages.

export class Fenwick {
  private tree: Float64Array;
  private vals: number[] = [];

  constructor(values: ArrayLike<number> = []) {
    this.tree = new Float64Array(1);
    this.build(values);
  }

  get size(): number {
    return this.vals.length;
  }

  build(values: ArrayLike<number>): void {
    const n = values.length;
    this.vals = Array.from(values);
    this.tree = new Float64Array(Math.max(16, n * 2) + 1);
    for (let i = 1; i <= n; i++) {
      this.tree[i]! += this.vals[i - 1]!;
      const j = i + (i & -i);
      if (j <= n) this.tree[j]! += this.tree[i]!;
    }
  }

  push(value: number): void {
    const n = this.vals.length;
    if (n + 1 >= this.tree.length) {
      this.vals.push(value);
      this.build(this.vals);
      return;
    }
    this.vals.push(value);
    const i = n + 1;
    // The new node covers (i - lowbit(i), i]: the value plus the nodes below it.
    this.tree[i] = value + this.prefix(n) - this.prefix(i - (i & -i));
  }

  get(i: number): number {
    return this.vals[i] ?? 0;
  }

  set(i: number, value: number): void {
    const d = value - (this.vals[i] ?? 0);
    if (!d) return;
    this.vals[i] = value;
    for (let k = i + 1; k <= this.vals.length; k += k & -k) this.tree[k]! += d;
  }

  /** The sum of rows `[0, i)`: the top of row `i`. */
  prefix(i: number): number {
    let s = 0;
    for (let k = Math.min(i, this.vals.length); k > 0; k -= k & -k) s += this.tree[k]!;
    return s;
  }

  total(): number {
    return this.prefix(this.vals.length);
  }

  /** The row that holds offset `x` (the last row for offsets past the end). */
  find(x: number): number {
    const n = this.vals.length;
    if (n === 0) return 0;
    if (x <= 0) return 0;
    let pos = 0;
    let rest = x;
    let step = 1;
    while (step * 2 <= n) step *= 2;
    for (; step > 0; step >>= 1) {
      const next = pos + step;
      if (next <= n && this.tree[next]! <= rest) {
        pos = next;
        rest -= this.tree[next]!;
      }
    }
    return Math.min(pos, n - 1);
  }
}
