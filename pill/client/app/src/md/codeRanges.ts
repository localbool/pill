// Where a text's code is, as the record finds it when it relinks a moved wiki page (`pill_proto::wiki::fenced_blocks`,
// `code_spans`): fenced blocks (backticks or tildes, inside quotes and indents too) and inline code spans. Shared by
// what cuts Markdown into blocks (`split.ts`) and what finds links between wiki pages (`wiki/wikiLinks.ts`). Each is
// one pass over the text: no pattern that can backtrack, and no stretch read again for every mark in it.

/** The container a line's leading marks put it in: how many `>` marks, and how far it is indented after the last. */
function containerOf(lead: string): { quotes: number; indent: number } {
  let quotes = 0;
  for (const c of lead) if (c === ">") quotes++;
  const after = lead.slice(lead.lastIndexOf(">") + 1);
  let indent = 0;
  for (const c of after) indent = c === "\t" ? indent + 4 - (indent % 4) : indent + 1;
  return { quotes, indent };
}

/** A line with its line break (`\n`, and any `\r` before it) let go: read from its end, never by a pattern. */
function bareLine(text: string, start: number, end: number): string {
  let e = end;
  while (e > start && (text[e - 1] === "\n" || text[e - 1] === "\r")) e--;
  return text.slice(start, e);
}

/** How far a line's leading spaces, tabs and quote marks run. */
function leadOf(line: string): number {
  let n = 0;
  while (n < line.length && (line[n] === " " || line[n] === "\t" || line[n] === ">")) n++;
  return n;
}

/**
 * Where the fenced code blocks of a text are, as `[from, to)` offsets, their fence lines included
 * (`pill_proto::wiki::fenced_blocks`): a line of three or more backticks or tildes opens one, however it is indented
 * and inside quotes; the next line of at least as many of the same, and nothing else, in the same container, closes
 * it. One never closed runs to the end.
 */
export function fencedBlocks(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let open: { from: number; c: string; n: number; quotes: number; indent: number } | null = null;
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf("\n", at);
    const lineEnd = nl < 0 ? text.length : nl + 1;
    const start = at;
    at = lineEnd;
    const bare = bareLine(text, start, lineEnd);
    const lead = leadOf(bare);
    const rest = bare.slice(lead);
    const { quotes, indent } = containerOf(bare.slice(0, lead));
    const fence = (c: string) => {
      let n = 0;
      while (rest[n] === c) n++;
      return n;
    };
    if (open && quotes < open.quotes) {
      out.push([open.from, start]);
      open = null;
    }
    if (!open) {
      for (const c of ["`", "~"]) {
        const n = fence(c);
        if (n >= 3 && !(c === "`" && rest.indexOf("`", n) >= 0)) {
          open = { from: start, c, n, quotes, indent };
          break;
        }
      }
    } else if (quotes === open.quotes && indent <= Math.max(open.indent, 3) && fence(open.c) >= open.n && rest.slice(fence(open.c)).trim() === "") {
      out.push([open.from, at]);
      open = null;
    }
  }
  if (open) out.push([open.from, text.length]);
  return out;
}

/** Whether the line starting at `from` is blank (or there is none). */
function blankAfter(text: string, from: number): boolean {
  for (let i = from; i < text.length && text[i] !== "\n"; i++) if (!" \t\r".includes(text[i]!)) return false;
  return true;
}

/**
 * Where the inline code spans of a text with no fenced block are (`pill_proto::wiki::code_spans`): a run of backticks
 * opens one, the next run of exactly as many closes it, across lines but never past a blank line. A run never closed
 * is plain text.
 *
 * The same spans the record finds, found in one pass: every run of backticks and every line break before a blank line
 * is listed once, then each opener is matched to the next run of its length by a pointer that only moves forward, so
 * a text full of runs that never close is still read once, not once per run.
 */
export function codeSpans(text: string): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  /** The line breaks a span never crosses: each one followed by a blank line. */
  const stops: number[] = [];
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === "`") {
      let n = 1;
      while (text[i + n] === "`") n++;
      runs.push([i, n]);
      i += n;
      continue;
    }
    if (c === "\n" && blankAfter(text, i + 1)) stops.push(i);
    i++;
  }
  // The runs of each length, in order, and how far each length's list has been read.
  const byLen = new Map<number, number[]>();
  runs.forEach(([, n], k) => {
    const list = byLen.get(n);
    if (list) list.push(k);
    else byLen.set(n, [k]);
  });
  const read = new Map<number, number>();
  const out: Array<[number, number]> = [];
  let stop = 0;
  for (let k = 0; k < runs.length; ) {
    const [pos, n] = runs[k]!;
    while (stop < stops.length && stops[stop]! < pos + n) stop++;
    const limit = stop < stops.length ? stops[stop]! : Infinity;
    const list = byLen.get(n)!;
    let p = read.get(n) ?? 0;
    while (p < list.length && list[p]! <= k) p++;
    read.set(n, p);
    const close = p < list.length ? list[p]! : -1;
    if (close >= 0 && runs[close]![0] < limit) {
      out.push([pos, runs[close]![0] + n]);
      k = close + 1;
    } else k++;
  }
  return out;
}

/** Every stretch of a text that is code (fenced blocks, then inline spans in the prose between), in order. */
export function codeRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at = 0;
  const prose = (from: number, to: number) => {
    for (const [a, b] of codeSpans(text.slice(from, to))) out.push([from + a, from + b]);
  };
  for (const [from, to] of fencedBlocks(text)) {
    prose(at, from);
    out.push([from, to]);
    at = to;
  }
  prose(at, text.length);
  return out;
}
