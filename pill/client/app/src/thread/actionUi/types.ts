// What an action is drawn as (Native Action UI, architecture/native-action-ui): a parser reads what a call was given and
// returned into an `ActionPresentation`, plain data, and `kit/ActionView.tsx` draws it. No parser touches the page and no
// component parses, so every surface that opens an action (a thread's line, a subagent's step, a script's call) draws the
// same thing from the same words.

/** What a mark's colour says: open or added, closed or removed, merged, or nothing. A word or a glyph always says it too. */
export type Hue = "go" | "stop" | "done" | "rest";

/** The collapsed line's one chip: what it was about (gives way first) and how much came back (never cut). */
export interface RowChip {
  target?: string;
  count?: string;
  /** A change's lines, in place of a count. */
  delta?: { added: number; removed: number };
}

/** One thing a call was given or a record says: its name (left out where the value says it alone) and its value. */
export interface Fact {
  k?: string;
  v: string;
  /** Code, a path, an address: the mono face, always left to right. */
  mono?: boolean;
  /** Left out where the line's own words already say its value (the channel in `Posted to releases`). */
  once?: boolean;
}

/** What the action was about, first in its drawer. */
export interface Subject {
  text: string;
  mono?: boolean;
  /** Said as a search was typed. */
  query?: boolean;
  /** The command's own words, quieter than what it was about: the line over it already says them in words. */
  command?: boolean;
  /** An `https:` address, checked by the parser that says it (`httpsHref`). */
  href?: string;
}

export interface RecordRow {
  glyph: string;
  hue: Hue;
  id: string;
  title: string;
  state: string;
  code?: string;
  at?: number;
  href?: string;
}

export interface ResultRow {
  title: string;
  host: string;
  href: string;
  at?: number;
  snippet?: string;
}

export interface MatchFile {
  path: string;
  lines: Array<{ n: number | null; text: string }>;
}

export interface TableCol {
  key: string;
  label: string;
  num?: boolean;
  mono?: boolean;
  flag?: boolean;
  time?: boolean;
}

export type Section =
  | { kind: "records"; rows: RecordRow[] }
  | { kind: "diff"; path: string; patch: string; numbered: boolean; lines: number }
  | { kind: "mail"; subject: string; body: string }
  | { kind: "bubble"; body: string; said: string }
  | { kind: "results"; rows: ResultRow[] }
  | { kind: "matches"; query: string; files: MatchFile[]; total: number }
  | { kind: "words"; body: string }
  | { kind: "console"; command: string; output: string }
  | { kind: "table"; cols: TableCol[]; rows: string[][] }
  | { kind: "facts"; rows: Fact[] }
  | { kind: "text"; text: string };

export interface ActionPresentation {
  chip: RowChip | null;
  subject: Subject | null;
  /** Someone it went to, drawn as a person in place of a subject. */
  person?: { name: string; address: string };
  /** What it was given, each a chip. What came back is never one: that is the tally's. */
  facts: Fact[];
  /** What came back, counted, over its rows: `2 open`, `1 draft`. */
  tally?: string[];
  /** How it stands, where the action's own line does not say it (Sent, Delivered, Started, Exit 0): the
   * drawer leaves it out where the line does. */
  status?: string;
  sections: Section[];
  /** The call as it was made: a command to paste, or its input as JSON, and each argument of several lines (a patch, a
   * post) as it was written, never as one escaped line. */
  raw: { command: string | null; input: string; written: Array<{ k: string; v: string }> };
}

/** What a parser is told of an action besides its detail. */
export interface ActionFactsIn {
  toolId?: string;
  integration?: string;
  state?: string;
}
