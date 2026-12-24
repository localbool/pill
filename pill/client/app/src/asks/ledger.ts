// The open ask's brief as a ledger (Asks v2, slice 4; owner, 8 Dec 2026: "the context can be quite heavy and may be
// multiple stages; build a UX for that, not for one line context passes"). The agent's context is cut at its own
// headings: each part it named goes under its own short name in the label column. What it says before its first
// heading is why the ask reached the member; with no heading at all, its first paragraph is, and the rest is About.
// Lists, code and quotes keep their shape: only a heading outside fenced code starts a part. Pure.

export type Section = { label: string; text: string };

/** A label at most this long; a longer heading is cut at a word. */
const LABEL_MOST = 40;

/** A heading's words as a label: no marks, no trailing colon, short. */
export function labelOf(heading: string): string {
  const plain = heading
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, "$1$2")
    .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, "$1$2")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[:：]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= LABEL_MOST) return plain;
  const cut = plain.slice(0, LABEL_MOST + 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > 12 ? cut.slice(0, at) : plain.slice(0, LABEL_MOST)).trim()}…`;
}

/** A heading line outside code, at the line's start: `#`, `##` or `###` and its words. One indented (in a list
 * item, say) is the item's words, never a new part. */
const HEADING = /^(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** A fenced code block open: its fence's character and length. */
type Fence = { ch: string; len: number } | null;

/**
 * The fence a line leaves open: a line of three or more backticks or tildes opens one; only a line of the same
 * character, at least as long and with nothing after it, closes it (CommonMark).
 */
export function fenceAfter(open: Fence, line: string): Fence {
  const f = line.match(FENCE);
  if (!f) return open;
  const run = f[1]!;
  if (!open) return { ch: run[0]!, len: run.length };
  return run[0] === open.ch && run.length >= open.len && !f[2]!.trim() ? null : open;
}

/**
 * The agent's context in the parts it named. Before its first heading: Why. With no heading: the first paragraph is
 * Why and the rest About. An empty part is left out; a part named twice keeps both.
 */
export function sectionsOf(context: string): Section[] {
  const lines = context.replace(/\r\n?/g, "\n").split("\n");
  const out: Section[] = [];
  let label = "Why";
  let body: string[] = [];
  let fence: Fence = null;
  let headings = 0;
  const flush = () => {
    const text = body.join("\n").trim();
    if (text) out.push({ label, text });
    body = [];
  };
  for (const line of lines) {
    if (FENCE.test(line) || fence) {
      const was = fence;
      fence = fenceAfter(fence, line);
      if (was || fence) {
        body.push(line);
        continue;
      }
    }
    const h = fence ? null : line.match(HEADING);
    if (h) {
      flush();
      headings++;
      label = labelOf(h[2]!) || "About";
      continue;
    }
    body.push(line);
  }
  flush();
  if (headings > 0) return out;
  // No heading: the first paragraph (outside code) says why; the rest is about it.
  const whole = out[0]?.text ?? "";
  if (!whole) return [];
  const split = firstParagraphEnd(whole);
  if (split < 0) return [{ label: "Why", text: whole }];
  const why = whole.slice(0, split).trim();
  const about = whole.slice(split).trim();
  return about ? [{ label: "Why", text: why }, { label: "About", text: about }] : [{ label: "Why", text: why }];
}

/** Where the first paragraph of plain words ends (a blank line outside code), or -1 when it is the whole text. */
function firstParagraphEnd(text: string): number {
  let fence: Fence = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const was = fence;
    fence = fenceAfter(fence, line);
    if (!was && !fence && !line.trim() && at > 0) return at;
    at += line.length + 1;
  }
  return -1;
}
