// A CSV/TSV edited in the page: cells, the header's names, rows added and taken out, a column added at the end, each
// one undo step, and the file written back so only what was edited changes. A record never touched is written as the
// file had it, byte for byte (its quoting, its spacing); an edited one is written per RFC 4180 with the file's own
// delimiter. Each record read keeps the line end the file wrote after it (a file mixing CRLF and LF keeps both); a
// record added is ended with the file's first one. Its last line end and its byte-order mark are kept. Pure, no page:
// the tests load it as is.

import { cellAt, recordText, uniqueColumns } from "./tabular";
import type { DelimitedSource, Row } from "./tabular";
import { textLayoutOf, utf8Bytes } from "./textEdit";
import type { TextLayout } from "./textEdit";

type Op =
  | { k: "cell"; at: number; before: Row; after: Row }
  | { k: "insert"; at: number; row: Row }
  | { k: "delete"; at: number; row: Row }
  | { k: "head"; before: string[]; after: string[] }
  | { k: "column"; before: { width: number; head: string[] }; after: { width: number; head: string[] } };

/** Where a step leaves the person: the row and the column it touched, when it touched one. */
export type Spot = { row: number; col: number } | null;

export class GridEdit {
  /** The records under the header, as edited. A row edited is a new array; one untouched is the one read. */
  readonly rows: Row[];
  private head: string[];
  private width: number;
  private readonly source: DelimitedSource;
  private readonly layout: TextLayout;
  /** Each untouched record's place among the file's records (the header is 0). */
  private readonly raw = new WeakMap<Row, number>();
  /** Each edited record's place among the file's records: its text is new, its line end the one it had. */
  private readonly from = new WeakMap<Row, number>();
  /** The header and the columns as read: the header is written as read while neither changed. */
  private readonly headRead: string[];
  private readonly widthRead: number;
  private done: (Op & { id: number })[] = [];
  private undone: (Op & { id: number })[] = [];
  private nextId = 1;
  /** The step the file was last saved at (0: as read). */
  private savedAt = 0;
  private columnsCache: { key: string; columns: string[] } | null = null;

  constructor(source: DelimitedSource, head: readonly string[], rows: readonly Row[], width: number) {
    this.source = source;
    this.layout = textLayoutOf(source.text);
    this.head = [...head];
    this.headRead = [...head];
    this.rows = [...rows];
    this.width = width;
    this.widthRead = width;
    this.rows.forEach((r, i) => this.raw.set(r, i + 1));
  }

  /** The column names drawn: the header's, made unique and never empty, as many as the widest row. */
  columns(): string[] {
    const key = `${this.width}\u0000${this.head.join("\u0000")}`;
    if (this.columnsCache?.key !== key) this.columnsCache = { key, columns: uniqueColumns(Array.from({ length: this.width }, (_, i) => this.head[i] ?? "")) };
    return this.columnsCache.columns;
  }

  /** The header cell as the file writes it (empty where it names none). */
  headAt(col: number): string {
    return this.head[col] ?? "";
  }

  get columnCount(): number {
    return this.width;
  }

  /** The id of the newest step in effect (0: none). */
  private get top(): number {
    return this.done[this.done.length - 1]?.id ?? 0;
  }

  /** Edits not saved: the file here is not the one last saved (an undo back to it is clean again). */
  get dirty(): boolean {
    return this.top !== this.savedAt;
  }

  /** How many steps stand between the file here and the one last saved. */
  get pending(): number {
    if (!this.dirty) return 0;
    const i = this.done.findIndex((o) => o.id === this.savedAt);
    // The saved step undone away (or never in this history): every step from the start counts, and at least one.
    return Math.max(1, i === -1 ? this.done.length + (this.savedAt === 0 ? 0 : 1) : this.done.length - 1 - i);
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }
  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** The file as it stands here is the one saved. */
  markSaved(at = this.top): void {
    this.savedAt = at;
  }

  /** The step to mark saved once a save of the file as it stands now lands. */
  get mark(): number {
    return this.top;
  }

  private apply(op: Op, forward: boolean): Spot {
    switch (op.k) {
      case "cell":
        this.rows[op.at] = forward ? op.after : op.before;
        return { row: op.at, col: -1 };
      case "insert":
        if (forward) this.rows.splice(op.at, 0, op.row);
        else this.rows.splice(op.at, 1);
        return { row: forward ? op.at : Math.min(op.at, this.rows.length - 1), col: -1 };
      case "delete":
        if (forward) this.rows.splice(op.at, 1);
        else this.rows.splice(op.at, 0, op.row);
        return { row: forward ? Math.min(op.at, this.rows.length - 1) : op.at, col: -1 };
      case "head":
        this.head = [...(forward ? op.after : op.before)];
        return null;
      case "column": {
        const s = forward ? op.after : op.before;
        this.width = s.width;
        this.head = [...s.head];
        return null;
      }
    }
  }

  private push(op: Op): Spot {
    const spot = this.apply(op, true);
    this.done.push({ ...op, id: this.nextId++ });
    this.undone = [];
    return spot;
  }

  /** A cell given a value; false when it already held it. */
  setCell(row: number, col: number, value: string): boolean {
    const before = this.rows[row];
    if (!before || col < 0 || col >= this.width || cellAt(before, col) === value) return false;
    const after = before.slice();
    // A short row gains the empty cells up to the one written (never a hole in it).
    for (let i = after.length; i < col; i++) after[i] = "";
    after[col] = value;
    const at = this.raw.get(before) ?? this.from.get(before);
    if (at !== undefined) this.from.set(after, at);
    this.push({ k: "cell", at: row, before, after });
    return true;
  }

  /** An empty row at `at` (0 to the row count); its index. */
  insertRow(at: number): number {
    const i = Math.max(0, Math.min(this.rows.length, at));
    this.push({ k: "insert", at: i, row: Array.from({ length: this.width }, () => "") });
    return i;
  }

  /** The row at `at` taken out; false when there is none. */
  deleteRow(at: number): boolean {
    const row = this.rows[at];
    if (!row) return false;
    this.push({ k: "delete", at, row });
    return true;
  }

  /** A column's header named `name`; false when it was already. */
  renameColumn(col: number, name: string): boolean {
    if (col < 0 || col >= this.width || this.headAt(col) === name) return false;
    const after = Array.from({ length: Math.max(this.head.length, col + 1) }, (_, i) => this.head[i] ?? "");
    after[col] = name;
    this.push({ k: "head", before: [...this.head], after });
    return true;
  }

  /** A column added at the end, named as the next free `Column N`; its index. */
  addColumn(): number {
    const col = this.width;
    const taken = new Set(this.columns());
    let n = col + 1;
    while (taken.has(`Column ${n}`)) n++;
    const head = Array.from({ length: col + 1 }, (_, i) => this.head[i] ?? "");
    head[col] = `Column ${n}`;
    this.push({ k: "column", before: { width: this.width, head: [...this.head] }, after: { width: col + 1, head } });
    return col;
  }

  undo(): Spot | undefined {
    const op = this.done.pop();
    if (!op) return undefined;
    this.undone.push(op);
    return this.apply(op, false);
  }

  redo(): Spot | undefined {
    const op = this.undone.pop();
    if (!op) return undefined;
    this.done.push(op);
    return this.apply(op, true);
  }

  /** Every step since the last save dropped (since it was read, when it never was): what is shown is what is saved. */
  revert(): void {
    while (this.dirty && this.done.length) this.undo();
    this.undone = [];
  }

  /** The line end the file wrote after record `i` (none after a last record that had none). */
  private eolAfter(i: number): string {
    const { text, spans } = this.source;
    const end = spans[2 * i + 1];
    return end === undefined ? "" : text.slice(end, spans[2 * i + 2] ?? text.length);
  }

  /**
   * The file as text, ready to save: the header and each untouched record as the file wrote them, the rest per RFC
   * 4180, each ended by the line end it had (one added, by the file's first), its last line end kept. A column added
   * widens the records that were full width (those already short stay as short as they were).
   */
  text(): string {
    const { delimiter: d, text, spans } = this.source;
    const { eol, trailing } = this.layout;
    const grown = this.width > this.widthRead ? this.width : 0;
    const rawOf = (i: number) => text.slice(spans[2 * i], spans[2 * i + 1]);
    /** Each record's text, and the line end it had (empty: the file's own). */
    const lines: string[] = [];
    const ends: string[] = [];
    const headSame = this.width === this.widthRead && this.head.length === this.headRead.length && this.head.every((h, i) => h === this.headRead[i]);
    const hasHead = spans.length >= 2;
    if (headSame && hasHead) lines.push(rawOf(0));
    else if (hasHead || this.head.length > 0) lines.push(recordText(this.head, d, Math.max(this.head.length, grown)));
    if (lines.length > 0) ends.push(hasHead ? this.eolAfter(0) : "");
    for (const row of this.rows) {
      const i = this.raw.get(row);
      const full = row.length >= this.widthRead;
      if (i !== undefined) lines.push(grown && full ? rawOf(i) + d.repeat(grown - row.length) : rawOf(i));
      else lines.push(recordText(row, d, grown && full ? grown : row.length));
      const at = i ?? this.from.get(row);
      ends.push(at === undefined ? "" : this.eolAfter(at));
    }
    const last = trailing || (lines.length > 0 && !hasHead);
    let out = "";
    for (let k = 0; k < lines.length; k++) out += k < lines.length - 1 || last ? lines[k] + (ends[k] || eol) : lines[k];
    return out;
  }

  /** The file as the bytes a save stores: UTF-8, its byte-order mark kept. */
  bytes(): Uint8Array {
    const t = this.text();
    return utf8Bytes(this.source.bom ? `\ufeff${t}` : t);
  }
}
