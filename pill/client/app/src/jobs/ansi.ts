// A job's output, with the colours terminals print (ANSI SGR), as runs of
// text and the classes that draw them; every other escape is dropped.

export interface Run {
  text: string;
  /** `f1`..`f15` a foreground, `b1`..`b15` a background, `bo`, `di`, `it`, `ul`. */
  cls: string;
  err?: boolean;
}

export interface Pen {
  fg: number | null;
  bg: number | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  under: boolean;
  /** An escape cut off at the end of the last piece, read with the next. */
  tail: string;
}

const plain = (): Pen => ({ fg: null, bg: null, bold: false, dim: false, italic: false, under: false, tail: "" });

/** An escape not yet whole at the end of a piece. */
// eslint-disable-next-line no-control-regex
const OPEN = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$/;

/**
 * What output never shows: control characters other than a line end and a
 * tab, and the marks that turn text right to left or hide it, which could
 * make a line read as something it is not.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function classes(p: Pen): string {
  const out: string[] = [];
  if (p.fg !== null) out.push(`f${p.fg}`);
  if (p.bg !== null) out.push(`b${p.bg}`);
  if (p.bold) out.push("bo");
  if (p.dim) out.push("di");
  if (p.italic) out.push("it");
  if (p.under) out.push("ul");
  return out.join(" ");
}

function apply(p: Pen, codes: number[]): void {
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]!;
    if (c === 0) Object.assign(p, { ...plain(), tail: p.tail });
    else if (c === 1) p.bold = true;
    else if (c === 2) p.dim = true;
    else if (c === 3) p.italic = true;
    else if (c === 4) p.under = true;
    else if (c === 22) (p.bold = false), (p.dim = false);
    else if (c === 23) p.italic = false;
    else if (c === 24) p.under = false;
    else if (c >= 30 && c <= 37) p.fg = c - 30;
    else if (c === 39) p.fg = null;
    else if (c >= 40 && c <= 47) p.bg = c - 40;
    else if (c === 49) p.bg = null;
    else if (c >= 90 && c <= 97) p.fg = c - 90 + 8;
    else if (c >= 100 && c <= 107) p.bg = c - 100 + 8;
    else if (c === 38 || c === 48) {
      // 256 colours: the first sixteen keep their names; the rest, the nearest of them, roughly.
      const fg = c === 38;
      if (codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        const n = codes[i + 2]!;
        const near = n < 16 ? n : n >= 232 ? (n > 243 ? 7 : 8) : 7;
        if (fg) p.fg = near;
        else p.bg = near;
        i += 2;
      } else if (codes[i + 1] === 2) {
        i += 4;
      }
    }
  }
}

/** Escapes besides colour: cursor moves, titles, bells. Dropped. */
// eslint-disable-next-line no-control-regex
const OTHER = /\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]|\x1b\[[0-?]*[ -/]*[@-~]/g;

/**
 * Text to runs. `err` marks stderr. A carriage return with no line end
 * after it (a progress bar) keeps only what came after it on that line.
 */
export function runs(text: string, err = false, pen: Pen = plain()): { runs: Run[]; pen: Pen } {
  const out: Run[] = [];
  // An escape cut in two by the pieces output comes in: its start waits
  // for its end, in the next.
  let whole = pen.tail + text;
  pen.tail = "";
  const open = OPEN.exec(whole);
  if (open && open[0].length <= 64) {
    pen.tail = open[0];
    whole = whole.slice(0, open.index);
  }
  const lines = whole.split("\n").map((l) => {
    const cr = l.lastIndexOf("\r");
    return cr >= 0 && cr < l.length - 1 ? l.slice(cr + 1) : l.replace(/\r$/, "");
  });
  const joined = lines.join("\n");
  // eslint-disable-next-line no-control-regex
  const sgr = /\x1b\[([0-9;]*)m/g;
  let at = 0;
  let m: RegExpExecArray | null;
  const push = (t: string) => {
    const clean = t.replace(OTHER, "").replace(HIDDEN, "");
    if (!clean) return;
    const cls = classes(pen);
    const last = out[out.length - 1];
    if (last && last.cls === cls && !!last.err === err) last.text += clean;
    else out.push({ text: clean, cls, ...(err ? { err } : {}) });
  };
  while ((m = sgr.exec(joined))) {
    push(joined.slice(at, m.index));
    apply(pen, m[1] ? m[1].split(";").map((n) => Number(n) || 0) : [0]);
    at = m.index + m[0].length;
  }
  push(joined.slice(at));
  return { runs: out, pen };
}

/** Text with every escape taken out: what Copy gives. */
export function bare(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, "").replace(OTHER, "").replace(HIDDEN, "");
}
