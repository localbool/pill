// The vocabulary as a CSV: written here for Export, read here for the
// import's preview. The hub reads the same CSV again when it is sent, and
// its count is the one kept.

export interface VocabEntry {
  term: string;
  aliases: string[];
  note: string;
}

export interface CsvRead {
  entries: VocabEntry[];
  /** Lines not taken: no term, or a term, spoken form or note that is not one. */
  skipped: number;
  /** Whether the first line named the columns. */
  header: boolean;
}

// The same as the hub's (`pill_proto::dictation`): both are tested on
// `crates/proto/src/vocab_cases.json`.
const TERM_HEADS = ["term", "word", "phrase"];
const ALIAS_HEADS = ["aliases", "alias", "sounds like", "sounds_like", "misheard", "spoken"];
const NOTE_HEADS = ["note", "notes", "context", "meaning", "description"];
const TERM_MOST = 120;
const ALIASES_MOST = 20;
/** What begins a cell a spreadsheet would run as a formula. */
const FORMULA = /^[=+\-@\t\r]/;

/** RFC 4180 lines: quoted fields keep commas, quotes doubled, line breaks. CR, LF and CRLF each end a line. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const s = text.replace(/^\uFEFF/, "");
  while (i < s.length) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += c;
      i++;
      continue;
    }
    if (c === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (c === "\r" && s[i + 1] === "\n") i++;
    } else field += c;
    i++;
  }
  if (quoted) throw new Error("A quoted field is never closed");
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

const fold = (s: string) => s.trim().toLowerCase();
const chars = (s: string) => [...s].length;
/** A cell as it was before it was guarded on export. */
const unguarded = (s: string) => (s.startsWith("'") && FORMULA.test(s.slice(1)) ? s.slice(1) : s);

function termOk(raw: string): string | null {
  const t = raw.trim();
  return t && !/[\r\n]/.test(t) && chars(t) <= TERM_MOST ? t : null;
}

/** Spoken forms: trimmed, each a term, none twice, none the term; `null` when one is not a term or there are too many. */
function aliasesOk(term: string, raw: string[]): string[] | null {
  const kept: string[] = [];
  for (const a of raw) {
    if (!a.trim()) continue;
    const alias = termOk(a);
    if (alias === null) return null;
    if (fold(alias) === fold(term) || kept.some((k) => fold(k) === fold(alias))) continue;
    kept.push(alias);
  }
  return kept.length > ALIASES_MOST ? null : kept;
}

/** Terms, aliases (split on `;` or `|`) and notes, as the hub reads them. */
export function parseVocabCsv(text: string): CsvRead {
  let rows: string[][];
  try {
    rows = csvRows(text).map((r) => r.map(unguarded));
  } catch {
    return { entries: [], skipped: 0, header: false };
  }
  let header = false;
  let cols = { term: 0, aliases: 1, note: 2 };
  const names = (rows[0] ?? []).map(fold);
  const at = (heads: string[]) => names.findIndex((n) => heads.includes(n));
  if (rows.length && at(TERM_HEADS) >= 0) {
    header = true;
    cols = { term: at(TERM_HEADS), aliases: at(ALIAS_HEADS), note: at(NOTE_HEADS) };
    rows.shift();
  }
  const entries: VocabEntry[] = [];
  let skipped = 0;
  for (const r of rows) {
    const term = termOk(r[cols.term] ?? "");
    const aliases = term === null ? null : aliasesOk(term, cols.aliases < 0 ? [] : (r[cols.aliases] ?? "").split(/[;|]/));
    const note = (cols.note < 0 ? "" : (r[cols.note] ?? "")).trim();
    if (term === null || aliases === null) {
      skipped++;
      continue;
    }
    const entry = { term, aliases, note: note.replace(/[\r\n]/g, " ") };
    // A term named again replaces the one before, where it was.
    const i = entries.findIndex((e) => fold(e.term) === fold(term));
    if (i >= 0) entries[i] = entry;
    else entries.push(entry);
  }
  return { entries, skipped, header };
}

/** A cell as written: a formula guarded with `'`, quoted where it must be. */
const cell = (raw: string) => {
  const s = FORMULA.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s;
};

/** The vocabulary as a CSV with a header, aliases joined by `; `. */
export function vocabCsv(entries: VocabEntry[]): string {
  return ["term,aliases,note", ...entries.map((e) => [e.term, e.aliases.join("; "), e.note].map(cell).join(","))].join("\n") + "\n";
}

/** Entries matching a search, by term, alias or note. */
export function searchVocab(entries: VocabEntry[], query: string): VocabEntry[] {
  const q = fold(query);
  if (!q) return entries;
  return entries.filter((e) => fold(e.term).includes(q) || e.aliases.some((a) => fold(a).includes(q)) || fold(e.note).includes(q));
}

/** Whether a selection may become a term: one line, at most 80 characters. */
export function termable(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 80 && !/[\r\n]/.test(t);
}
