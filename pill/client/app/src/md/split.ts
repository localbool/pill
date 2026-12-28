// An agent's reply, cut where it carries a block the app draws itself: a
// `chart`, a `table`, an `html-view` (`reply.formats` on the hub), or a
// shell block that gets Play. Everything else stays markdown, drawn as it
// was. A block still arriving (no closing fence yet) stays markdown until
// it is whole. A wiki page (`{ wiki: true }`) is cut for the blocks it draws:
// the same charts, tables and views, a `mermaid` diagram, a brand guide's
// `palette`/`swatch`, `typography`/`type-scale` and `gallery`, and GitHub's
// callouts (`> [!NOTE]`); a shell block there is only code, with no Play. A callout's body is cut again for the
// blocks and callouts inside it, down to `CALLOUT_DEPTH_MOST` callouts deep; past that its quotes stay Markdown, so
// a page of callouts nested hundreds deep is read a bounded number of times, never once a level.

import { codeRanges, fencedBlocks } from "./codeRanges";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";

export type Piece =
  | { kind: "md"; text: string }
  | { kind: "chart"; spec: unknown; raw: string }
  | { kind: "table"; spec: unknown; raw: string }
  | { kind: "view"; spec: unknown; raw: string }
  | { kind: "run"; lang: string; commands: string[]; raw: string; body: string }
  | { kind: "mermaid"; source: string; raw: string }
  | { kind: "palette"; body: string; raw: string }
  | { kind: "typography"; body: string; raw: string }
  | { kind: "gallery"; body: string; raw: string }
  | { kind: "callout"; tone: Tone; title: string; body: string; raw: string }
  | { kind: "card"; id: string; raw: string };

/**
 * The token a message names a pill.link card by, whole: `[[pill:card:crd_<ulid>]]` (PC-3b). An agent writes it in its
 * reply, or the member in a message; the thread or discussion draws the card in its place (`chat/ThreadCard.tsx`).
 */
export const CARD_TOKEN = /\[\[pill:card:(crd_[0-7][0-9A-HJKMNP-TV-Z]{25})\]\]/gi;

/**
 * A card's token on a line of its own (up to three spaces before it, as Markdown's paragraphs; spaces after): the only
 * place one is drawn, as agents are told to write it. Inside a list item, a table's row or a quote it stays words, so
 * none of those is ever cut in two.
 */
const CARD_LINE = /^ {0,3}\[\[pill:card:(crd_[0-7][0-9A-HJKMNP-TV-Z]{25})\]\][ \t]*$/gim;

/** Whether words may name a card (a cheap test before cutting them). */
export const namesCard = (text: string): boolean => text.includes("[[pill:card:");

/**
 * Words cut where a line of them is a card's token alone (`CARD_LINE`), outside code (inline or fenced: the writer's
 * literal text stays words): the words before, the card, the words after. A token still arriving (no `]]` yet), or one
 * in a sentence, a list, a table or a quote, stays words.
 */
export function cardsIn(text: string): Array<{ kind: "md"; text: string } | { kind: "card"; id: string; raw: string }> {
  if (!namesCard(text)) return [{ kind: "md", text }];
  const code = codeRanges(text);
  const inCode = (at: number) => code.some(([a, b]) => a <= at && at < b);
  const out: Array<{ kind: "md"; text: string } | { kind: "card"; id: string; raw: string }> = [];
  let at = 0;
  for (const m of text.matchAll(CARD_LINE)) {
    if (inCode(m.index)) continue;
    const before = text.slice(at, m.index);
    if (before.trim()) out.push({ kind: "md", text: before });
    out.push({ kind: "card", id: `crd_${m[1]!.slice(4).toUpperCase()}`, raw: m[0].trim() });
    at = m.index + m[0].length;
  }
  const tail = text.slice(at);
  if (tail.trim() || !out.length) out.push({ kind: "md", text: tail });
  return out;
}

/** A callout's kind, as GitHub writes it: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`. */
export type Tone = "note" | "tip" | "important" | "warning" | "caution";
/** What each is titled where its writer gave none, in the app's language as it is read. */
export const TONES: Readonly<Record<Tone, string>> = {
  get note() { return t("thread.md.tone.note"); },
  get tip() { return t("thread.md.tone.tip"); },
  get important() { return t("thread.md.tone.important"); },
  get warning() { return t("thread.md.tone.warning"); },
  get caution() { return t("thread.md.tone.caution"); },
};

/** A wiki page's own blocks, by the word after their fence. */
const WIKI_BLOCKS: Readonly<Record<string, "mermaid" | "palette" | "typography" | "gallery">> = {
  mermaid: "mermaid",
  palette: "palette",
  swatch: "palette",
  swatches: "palette",
  typography: "typography",
  "type-scale": "typography",
  gallery: "gallery",
};

const SHELLS = new Set(["sh", "bash", "zsh", "shell", "console", "shell-session"]);

/**
 * The commands of a shell block: with a `$ ` prompt on any line, only the
 * prompted lines (the rest is output shown with them); otherwise every line
 * that is not blank or a comment. A line ending in `\` runs on into the
 * next, prompted or not (a `$ ` or `> ` before it is the prompt's, not the
 * command's).
 */
export function commandsOf(body: string): string[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const PROMPT = /^\s*\$ /;
  const prompted = lines.some((l) => PROMPT.test(l));
  const out: string[] = [];
  let carry = "";
  for (const raw of lines) {
    let line = raw.trimEnd();
    if (carry) {
      // Runs on from the line before, whatever it starts with.
      if (prompted) line = line.replace(PROMPT, "").replace(/^\s*> /, "");
    } else if (prompted) {
      // Output shown with the commands.
      if (!PROMPT.test(line)) continue;
      line = line.replace(PROMPT, "");
    }
    if (!carry && (!line.trim() || line.trim().startsWith("#"))) continue;
    // The backslash stays: `sh -c` joins the lines itself, so the
    // command runs as one, as it was written.
    if (line.endsWith("\\")) {
      carry += `${line}\n`;
      continue;
    }
    out.push(carry + line);
    carry = "";
  }
  if (carry.trim()) out.push(carry.trimEnd());
  return out;
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** How many callouts deep a wiki page's callouts are cut out (a callout in a callout in…); deeper ones stay quotes. */
export const CALLOUT_DEPTH_MOST = 4;

/**
 * Cuts a reply into its pieces, in order. `wiki`: a wiki page's, with its own blocks and no Play. `calloutDepth`: how
 * many callouts deep `text` already sits (a callout's body is cut at its callout's depth plus one); from
 * `CALLOUT_DEPTH_MOST` on, no callout is cut out of it.
 */
export function split(text: string, opts: { wiki?: boolean; calloutDepth?: number } = {}): Piece[] {
  const out: Piece[] = [];
  // A little indent before a fence (spaces or tabs), and nothing after a closing one but spaces: never a blank line,
  // so a block's `raw` is the block alone and does not change as the lines around it stream in.
  const fence = /^([ \t]{0,3})(`{3,}|~{3,})([^\n`]*)\n/gm;
  let md = 0;
  let m: RegExpExecArray | null;
  while ((m = fence.exec(text))) {
    const [open, , ticks, infoRaw] = m;
    const info = (infoRaw ?? "").trim().split(/\s+/)[0]!.toLowerCase();
    const bodyStart = m.index + open.length;
    const close = new RegExp(`^[ \\t]{0,3}${ticks![0] === "`" ? "`" : "~"}{${ticks!.length},}[ \\t\\r]*$`, "m");
    const rest = text.slice(bodyStart);
    const c = close.exec(rest);
    if (!c) break;
    const body = rest.slice(0, c.index).replace(/\n$/, "");
    const end = bodyStart + c.index + c[0].length;
    fence.lastIndex = end;
    let piece: Piece | null = null;
    // Ended at its fence: a CR or spaces after it, arriving a moment later, never change it.
    const raw = text.slice(m.index, end).trimEnd();
    if (info === "chart" || info === "table" || info === "html-view") {
      const spec = parsed(body);
      if (spec && typeof spec === "object") piece = { kind: info === "html-view" ? "view" : info, spec, raw } as Piece;
    } else if (opts.wiki && WIKI_BLOCKS[info]) {
      const kind = WIKI_BLOCKS[info]!;
      if (body.trim()) piece = kind === "mermaid" ? { kind, source: body, raw } : { kind, body, raw };
    } else if (!opts.wiki && SHELLS.has(info)) {
      const commands = commandsOf(body);
      if (commands.length) piece = { kind: "run", lang: info, commands, raw, body };
    }
    if (!piece) continue;
    const before = text.slice(md, m.index);
    if (before.trim()) out.push({ kind: "md", text: before });
    out.push(piece);
    md = end;
  }
  const tail = text.slice(md);
  if (tail.trim() || !out.length) out.push({ kind: "md", text: tail });
  // A reply's words are cut again where they name a card (never a wiki page's: it names none).
  if (!opts.wiki) return out.flatMap((p): Piece[] => (p.kind === "md" ? cardsIn(p.text) : [p]));
  if ((opts.calloutDepth ?? 0) >= CALLOUT_DEPTH_MOST) return out;
  return out.flatMap((p) => (p.kind === "md" ? callouts(p.text) : [p]));
}

/** A quote's line: up to three spaces, `>`, and the one space after it, if any. */
const QUOTED = /^ {0,3}> ?/;
/** A callout's mark, at its line's start; its title is the rest of the line, trimmed (no pattern runs over it). */
const CALLOUT = /^ {0,3}> ?\[!(note|tip|important|warning|caution)\]/i;

/**
 * Markdown cut where it holds a callout: a quote whose first line is `> [!NOTE]` (or TIP, IMPORTANT, WARNING,
 * CAUTION), a title after the mark if one is written, its body the quote's other lines. Only a quote that starts a
 * block (the text's start or after a line that is not quoted) and never one inside a fenced code block.
 */
export function callouts(text: string): Piece[] {
  const fenced = fencedBlocks(text);
  // Lines are read in order, so the fenced blocks are too: a pointer that only moves forward.
  let f = 0;
  const inCode = (at: number) => {
    while (f < fenced.length && fenced[f]![1] <= at) f++;
    return f < fenced.length && fenced[f]![0] <= at;
  };
  const lines: Array<{ at: number; line: string }> = [];
  for (let at = 0; at < text.length; ) {
    const nl = text.indexOf("\n", at);
    const end = nl < 0 ? text.length : nl + 1;
    lines.push({ at, line: text.slice(at, end).replace(/\r?\n$/, "") });
    at = end;
  }
  const out: Piece[] = [];
  let md = 0;
  for (let i = 0; i < lines.length; i++) {
    const { at, line } = lines[i]!;
    const m = CALLOUT.exec(line);
    if (!m || inCode(at) || (i > 0 && QUOTED.test(lines[i - 1]!.line))) continue;
    let j = i + 1;
    while (j < lines.length && QUOTED.test(lines[j]!.line)) j++;
    const end = j < lines.length ? lines[j]!.at : text.length;
    const body = lines
      .slice(i + 1, j)
      .map((l) => l.line.replace(QUOTED, ""))
      .join("\n");
    const tone = m[1]!.toLowerCase() as Tone;
    const before = text.slice(md, at);
    if (before.trim()) out.push({ kind: "md", text: before });
    const title = line.slice(m[0].length).trim();
    out.push({ kind: "callout", tone, title: title || TONES[tone], body, raw: text.slice(at, end).trimEnd() });
    md = end;
    i = j - 1;
  }
  const tail = text.slice(md);
  if (tail.trim() || !out.length) out.push({ kind: "md", text: tail });
  return out;
}

/** A part in its slot: its `key` says which part it is, never how far its words have got. */
export type Slotted<P extends { kind: string }> = P & { key: string };

/**
 * A reply's parts, each in a slot that keeps its place while the reply streams, keyed so that a slot is always the
 * same part:
 * - A closed block (a chart, a table, a view, a shell block) by what it is: its kind and its text, and a count only
 *   when the same block comes twice. A block holds state of its own (a job run from it, a view closed or waiting to
 *   send, a chart shown as a table), so it must never be handed another block's: when older text arrives above the
 *   reply (its thread read further back), each block keeps its own slot wherever it now sits.
 * - A harness's directive by what it names, the same way.
 * - Markdown by the block it follows (`md@^` before any, `md@<that block's key>` after one). The words still arriving
 *   keep that key while they grow, so they are the same `Words` from the first to the last, patched as they come and
 *   never drawn again from nothing (drawn again, it showed the raw text, then a blank, then faded the whole message
 *   in, many times a second). And when older text joins above the reply, the slots already drawn keep their order
 *   (none sorts before a block it used to follow), so the list only gains rows: nothing already on the page is taken
 *   out and put back, which a browser without `moveBefore` (Safari) does by detaching it, reloading a view's frame,
 *   which the view takes for its page leaving and closes.
 * A part that reads as it did is the very same object (`was`, the last call's `kept`), so the blocks above the words
 * still arriving, or the turn drawn again as its thread's transcript moves on, are left as they are.
 */
export function slots<P extends { kind: string }>(parts: P[], was: Map<string, Slotted<P>>): { out: Slotted<P>[]; kept: Map<string, Slotted<P>> } {
  const kept = new Map<string, Slotted<P>>();
  const seen = new Map<string, number>();
  let after = "^";
  const out = parts.map((p) => {
    const raw = (p as { raw?: unknown }).raw;
    const md = p.kind === "md";
    const what = md ? `md@${after}` : `${p.kind}:${typeof raw === "string" ? raw.trimEnd() : JSON.stringify(p)}`;
    const n = seen.get(what) ?? 0;
    seen.set(what, n + 1);
    const key = n ? `${what}#${n}` : what;
    if (!md) after = key;
    // A block's key already says all it is (its raw, whole); words are told apart by their text too.
    const sig = md ? `${key}\u0000${JSON.stringify(p)}` : key;
    const same = was.get(sig) ?? { ...p, key };
    kept.set(sig, same);
    return same;
  });
  return { out, kept };
}
