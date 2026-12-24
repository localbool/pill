// A reply's table, read and sorted with no page.

import { namesEntity, piecesOf, readPieces } from "../attach/userText";

export interface Column {
  key: string;
  label: string;
  kind?: "number" | string;
}

export interface TableSpec {
  title?: string;
  columns: Column[];
  rows: Array<Record<string, unknown>>;
  sort?: string;
  desc?: boolean;
}

/** The most rows drawn. */
export const ROWS_MOST = 500;

export function readTable(raw: unknown): TableSpec | string {
  if (!raw || typeof raw !== "object") return "not a table";
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.columns) || !r.columns.length) return "a table needs columns";
  const columns: Column[] = r.columns
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object" && typeof (c as Record<string, unknown>).key === "string")
    .map((c) => ({ key: String(c.key), label: typeof c.label === "string" ? c.label : String(c.key), ...(typeof c.kind === "string" ? { kind: c.kind } : {}) }));
  const rows = Array.isArray(r.rows) ? r.rows.filter((x): x is Record<string, unknown> => !!x && typeof x === "object").slice(0, ROWS_MOST) : [];
  // A column whose every value is a number sorts and aligns as one.
  for (const c of columns) if (!c.kind && rows.length && rows.every((row) => typeof row[c.key] === "number" || row[c.key] == null)) c.kind = "number";
  return {
    ...(typeof r.title === "string" && r.title ? { title: r.title } : {}),
    columns,
    rows,
    ...(typeof r.sort === "string" ? { sort: r.sort } : {}),
    ...(r.desc === true ? { desc: true } : {}),
  };
}

/**
 * The rows in order: by a column, a number by its value, words as words read. `text`: how a cell reads for sorting
 * (a cell naming an entity by its title rather than its id); left out, as it is written.
 */
export function sortRows(t: TableSpec, by: { key: string; desc: boolean } | null, text: (v: unknown) => string = (v) => String(v)): Array<Record<string, unknown>> {
  if (!by) return t.rows;
  const col = t.columns.find((c) => c.key === by.key);
  const numeric = col?.kind === "number";
  // Each cell read once, not once per comparison.
  const read = new Map<Record<string, unknown>, string>();
  const words = (r: Record<string, unknown>) => {
    let w = read.get(r);
    if (w === undefined) read.set(r, (w = text(r[by.key])));
    return w;
  };
  const out = [...t.rows].sort((a, b) => {
    const x = a[by.key];
    const y = b[by.key];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = numeric ? Number(x) - Number(y) : words(a).localeCompare(words(b), undefined, { numeric: true, sensitivity: "base" });
    return by.desc ? -c : c;
  });
  return out;
}

/**
 * How a cell reads for sorting: one naming an entity by its title (`title`, else the id as written), anything else
 * exactly as `sortRows` reads it with no reader (`String(v)`), so numbers mixed with words in a column, and backticks
 * in plain words, sort as they always have. A list naming an entity reads as its items, each naming one by its title.
 */
export function cellSortText(v: unknown, title: (id: string) => string): string {
  if (typeof v === "string") {
    const pieces = piecesOf(v);
    return namesEntity(pieces) ? readPieces(pieces, title) : v;
  }
  if (Array.isArray(v)) {
    const items = cellItems(v).map((s) => ({ s, pieces: s ? piecesOf(s) : [] }));
    if (!items.some((i) => namesEntity(i.pieces))) return String(v);
    return items
      .filter((i) => i.s)
      .map((i) => (namesEntity(i.pieces) ? readPieces(i.pieces, title) : i.s))
      .join(", ");
  }
  return String(v);
}

/** A cell as words: a number in the reader's own digits, a list as its items, anything else not a plain value blank. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (Array.isArray(v)) return cellItems(v).join(", ");
  if (typeof v === "object") return "";
  return String(v);
}

/** A list cell's items as words, each a plain value (an object in it is left out, not shown as data). */
export function cellItems(v: readonly unknown[]): string[] {
  return v.filter((x) => x === null || typeof x !== "object").map((x) => cellText(x));
}
