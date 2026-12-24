// Inline Markdown in a line of an agent's thinking, read with no page (`inline.tsx` draws it).

/**
 * A run of a line: words, code, or bold or italic words. Bold or italic words that hold code or the other emphasis
 * (`**Held back — `IH-1`**`) carry their own runs as `kids`; plain ones carry none.
 */
export type Span = { t: "text" | "code"; s: string } | { t: "b" | "i"; s: string; kids?: Span[] };

const RE = /(`+)([^`]+?)\1|\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|__(?=\S)([\s\S]+?)(?<=\S)__|(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\w)|(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g;

/**
 * Where a line cut short left a marker open (`**Held back — `, `` (`5b18 ``, `Done **almost`): the last opener of
 * each kind that nothing closes, at the line's own level. An opener starts the line or follows a space or an opening
 * mark, and has words right after it; `__` opens only on a capital (`__dirname`, `FOO__BAR` are words). Anything else is
 * written as it is: `2 ** 10`, `` the ` key ``, a marker inside words. Closed markers are runs before this sees them.
 */
const OPENER = /(?<=^|[\s([{"'“‘—–:-])(?:\*\*(?=\S)|__(?=[A-Z])|`+(?=[^\s`]))/g;

function cuts(text: string, plain: Array<[number, number]>): Set<number> {
  const last = new Map<string, [number, number]>();
  for (const [from, to] of plain) {
    for (const m of text.slice(from, to).matchAll(OPENER)) {
      const kind = m[0][0] === "`" ? "`" : m[0];
      // An opener whose line was cut: what follows it holds no marker of its kind that could have closed it.
      last.set(kind, [from + m.index!, m[0].length]);
    }
  }
  const out = new Set<number>();
  for (const [at, n] of last.values()) for (let k = 0; k < n; k++) out.add(at + k);
  return out;
}

function parse(text: string, depth: number): Span[] {
  const out: Span[] = [];
  const runs: Array<Span | [number, number]> = [];
  let at = 0;
  for (const m of text.matchAll(RE)) {
    if (m.index! > at) runs.push([at, m.index!]);
    if (m[2] !== undefined) runs.push({ t: "code", s: m[2] });
    else {
      const bold = m[3] !== undefined || m[4] !== undefined;
      const s = (bold ? (m[3] ?? m[4]) : (m[5] ?? m[6]))!;
      // Inside bold or italics, code and the other emphasis are drawn too; two levels deep is as far as a line goes.
      const kids = depth < 2 ? parse(s, depth + 1) : [];
      const plainOnly = kids.length === 1 && kids[0]!.t === "text" && kids[0]!.s === s;
      runs.push(kids.length && !plainOnly ? { t: bold ? "b" : "i", s, kids } : { t: bold ? "b" : "i", s });
    }
    at = m.index! + m[0].length;
  }
  if (at < text.length) runs.push([at, text.length]);
  // Only the line itself is ever cut: a run inside bold or italics closed, so its markers stay as written.
  const drop = depth === 0 ? cuts(text, runs.filter((r): r is [number, number] => Array.isArray(r))) : new Set<number>();
  for (const r of runs) {
    if (!Array.isArray(r)) out.push(r);
    else {
      let w = "";
      for (let k = r[0]; k < r[1]; k++) if (!drop.has(k)) w += text[k];
      if (w) out.push({ t: "text", s: w });
    }
  }
  return out;
}

/** Inline Markdown in spans: `**bold**`, `__bold__`, `*italic*`, `_italic_`, `` `code` ``, nested. Anything else is words. */
export function spans(text: string): Span[] {
  return parse(text, 0);
}

/** A line's words as read, its markers gone: what a screen reader and a tooltip say. */
export function plain(text: string): string {
  const walk = (xs: Span[]): string => xs.map((x) => ((x.t === "b" || x.t === "i") && x.kids ? walk(x.kids) : x.s)).join("");
  return walk(spans(text));
}

/** A thought's title, when it opens with one in bold (or as a heading), and what follows it. */
export function titled(text: string): { title: string | null; rest: string } {
  const t = text.replace(/^\s+/, "");
  const m = /^(?:\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|#{1,6}\s+([^\n]+?))[ \t]*(?:\n+|$)/.exec(t);
  if (!m) return { title: null, rest: text.trim() };
  return { title: (m[1] ?? m[2] ?? m[3])!.trim(), rest: t.slice(m[0].length).trim() };
}
