// A licence text as a page reads it, with every character kept. Licence files are wrapped by hand near 75 columns, which
// on a phone breaks each line twice. So the lines of one sentence are found here and drawn as one paragraph
// (`white-space: normal` shows their line ends as spaces): the characters on the page are the file's, all of them, and
// only where a line ends changes. A line this does not know stays a line of its own, as the file has it.

/** `rule`: a line of dashes. `centre`: a title set in the middle by its spaces. */
export type LineKind = "text" | "rule" | "centre";

/** Lines read as one, or the blank lines between two paragraphs (`gap`). Every piece's `text` in order is the file. */
export interface Paragraph {
  gap: boolean;
  text: string;
  /** `head`: how much of the line, from its start, is a title. */
  lines: Array<{ kind: LineKind; text: string; indent: number; head?: number }>;
}

/** Narrower than this with the next line's first word on it, a line ended because its writer ended it. */
const WRAPS_AT = 64;
const RULE = /^\s*([-=*_~#])\1{9,}\s*$/;
/** What begins a line of its own: a list's mark, a comment, a table, a quote, a copyright line. */
const STARTS = /^\s*(?:[-*+•]\s|[|>#]|\/\/|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)]\s|copyright\b.*(?:\(c\)|©|\d{4}))/i;

/** The columns a line starts in by, a tab to the next eighth. */
function indentOf(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " ") n++;
    else if (c === "\t") n += 8 - (n % 8);
    else break;
  }
  return n;
}

function kindOf(line: string): LineKind {
  if (RULE.test(line)) return "rule";
  return indentOf(line) >= 16 && line.trim().length <= 60 ? "centre" : "text";
}

/** Whether `next` goes on with the sentence `line` was cut in; `first`: `line` begins its paragraph's piece. */
function goesOn(line: string, next: string, first: boolean): boolean {
  if (kindOf(line) !== "text" || kindOf(next) !== "text" || STARTS.test(next)) return false;
  if (!first && indentOf(line) !== indentOf(next)) return false;
  // A copyright line that ends in its address is whole; a line cut short goes on when the next begins mid-sentence.
  if (/^\s*copyright\b.*[>)]\s*$/i.test(line)) return false;
  if (line.trimEnd().length >= 40 && /^\s*[a-z]+[\s,;]/.test(next)) return true;
  return line.trimEnd().length + 1 + next.trim().split(/\s/, 1)[0]!.length > WRAPS_AT;
}

/** A line in capitals with no full stop: `PREAMBLE`, `2. GRANT OF RIGHTS`. */
const CAPITALS = /^[^a-z]*[A-Z]{3}[^a-z]*[^a-z.,;:]$/;
/** A numbered title, alone (`1. Source Code.`) or before its own words (`2. Grant of Copyright License. Subject to`). */
const NUMBERED = /^\s*\d{1,2}\. {1,2}([A-Z][^.]{2,70})\.(?=\s*$| +[A-Z])/;
/** What a text opens with when it says its own name: `MIT License`, `Eclipse Public License - v 2.0`. */
const NAMED = /^(?:The )?[A-Z][\w .-]* License(?: \(\w+\)| - v ?[\d.]+)?$/;
/** A title's longer words are all capitalized; a sentence's are not. */
const SENTENCE = /\b[a-z]{5,}/;

/** Marks what a text is found by: its own name where it `opens` with it, a title between two rules or set in the middle,
 * and each part's name. */
function markHeads({ lines }: Paragraph, opens: boolean): void {
  // One text under several names (the notices in Google's libraries): between two rules, a short line for each.
  if (lines.length > 3 && lines[0]!.kind === "rule" && lines.at(-1)!.kind === "rule") {
    const names = lines.slice(1, -1);
    if (names.every((l) => l.kind === "text" && l.text.trim().length <= 72 && !/[.,;:]$/.test(l.text.trim()))) for (const l of names) l.head = l.text.length;
  }
  lines.forEach((l, i) => {
    if (l.kind === "rule" || (i > 0 && lines[i - 1]!.kind !== "rule")) return;
    const said = l.text.trim();
    const next = lines[i + 1];
    const alone = said.length <= 72 && !said.includes("\n");
    const numbered = NUMBERED.exec(l.text);
    // Capitals go on in capitals only under a short name (`DISCLAIMER`): a longer line is the disclaimer itself.
    const capitals = CAPITALS.test(said) && (!next || /[a-z]/.test(next.text) || said.length <= 24);
    if (alone && (l.kind === "centre" || (i > 0 && next?.kind === "rule") || capitals || (opens && NAMED.test(said)))) l.head = l.text.length;
    else if (numbered && !SENTENCE.test(numbered[1]!)) l.head = numbered[0].length;
  });
}

export function paragraphs(text: string): Paragraph[] {
  const out: Paragraph[] = [];
  let above = "";
  // Each line with its own end, so the pieces add up to the text.
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const gap = !line.trim();
    let p = out.at(-1);
    if (!p || p.gap !== gap) out.push((p = { gap, text: "", lines: [] }));
    p.text += line;
    if (gap) continue;
    const was = p.lines.at(-1);
    if (was && goesOn(above, line, above === was.text)) {
      was.text += line;
      // A first line set in, as the GPL's are, sets in no paragraph.
      was.indent = Math.min(was.indent, indentOf(line));
    } else p.lines.push({ kind: kindOf(line), text: line, indent: indentOf(line) });
    above = line;
  }
  const words = out.filter((p) => !p.gap);
  for (const p of words) markHeads(p, p === words[0]);
  return out;
}

/** Whether a quoted text is a Markdown file of its own: it opens with a title or fences a text itself. */
export const isMarkdown = (text: string): boolean => /^# \S/.test(text) || /^(?:```|~~~)/m.test(text);

/** A Markdown file in its parts: its words, and each fenced text (a licence or a notice given in full) without its fence. */
export function fencedParts(md: string): Array<{ fenced: boolean; text: string }> {
  const out: Array<{ fenced: boolean; text: string }> = [];
  let fence: string | null = null;
  let held = "";
  const end = (fenced: boolean) => {
    if (held.trim()) out.push({ fenced, text: held });
    held = "";
  };
  for (const line of md.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
    if (fence === null && mark && !(mark[1]![0] === "`" && mark[2]!.includes("`"))) {
      end(false);
      fence = mark[1]!;
    } else if (fence !== null && mark && !mark[2]!.trim() && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length) {
      end(true);
      fence = null;
    } else held += line;
  }
  end(fence !== null);
  return out;
}

/** The words of a Markdown file cut before each heading of its first two levels, so a long one is drawn a part at a time. */
export const mdSections = (md: string): string[] => md.split(/^(?=#{1,2} )/m).filter((s) => s.trim());
