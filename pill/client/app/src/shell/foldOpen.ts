// Whether a fold the member opened opens again by itself (the sidebar's paged folds: Settled). Its first page can say
// none just before a row the hub has just settled reaches the hub's own copy (the read went ahead of the row): the fold
// closes for that moment, then the row comes. A fold the member opened on this list that a none closed before it drew a
// single row opens again as rows come to it, as the member left it. One that drew rows and lost them all (the member
// restored the last) was closed by them for good: a thread settled later finds it closed. The member's own fold or
// open, or another project's list (the column keeps the list as it moves between projects), forgets it: a fold left
// open into a project with none closes there for good. No timer: what tells the two apart is whether it drew a row.

export interface FoldOpening {
  /** Another project's list (or Home's): nothing carries over. */
  scoped(): void;
  /** The open fold drew a row. */
  drew(): void;
  /** The hub's none, or every row it counted gone: whether the fold, open and holding none, closes. */
  none(open: boolean, count: number): boolean;
  /** Rows came to it: whether it opens again. */
  rows(): boolean;
  /** The member opened it (`true`) or folded it. */
  toggled(opening: boolean): void;
}

export function foldOpening(): FoldOpening {
  let drew = false;
  let closed = false;
  // The member opened it on the list shown, and no none has closed it since.
  let armed = false;
  return {
    scoped() {
      armed = false;
      drew = false;
      closed = false;
    },
    drew() {
      drew = true;
    },
    none(open, count) {
      if (!open || count !== 0) return false;
      closed = armed && !drew;
      armed = false;
      return true;
    },
    rows() {
      if (!closed) return false;
      closed = false;
      return true;
    },
    toggled(opening) {
      closed = false;
      armed = opening;
      if (opening) drew = false;
    },
  };
}
