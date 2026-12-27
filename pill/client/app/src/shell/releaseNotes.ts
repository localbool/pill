// Release versions read and ordered as the record orders them (`pill_proto::release_version::ReleaseVersion`), a
// release's notes as the parts they are drawn in, and the version a page ran before an update reloaded it: what the
// first screen needs of What's New (`Update.tsx`, `whatsNewState.ts`). Making the feed into What's New's own page is
// `whatsNewLogic.ts`, fetched with it. Pure, with no page.

// ------------------------------------------------------------------ versions

export interface ParsedVersion {
  major: bigint;
  minor: bigint;
  patch: bigint;
  pre: string[];
}

const U64_MAX = (1n << 64n) - 1n;
const IDS = /^[0-9A-Za-z-]+$/;
const DIGITS = /^[0-9]+$/;
const LEADING_ZERO = /^0[0-9]+$/;

/** Dot-separated identifiers, each non-empty `[0-9A-Za-z-]`. */
const identifiers = (text: string) => text !== "" && text.split(".").every((id) => IDS.test(id));
/** A `u64` as Rust's `parse::<u64>` reads one: digits only, and in range. */
const u64 = (text: string): bigint | null => {
  if (!DIGITS.test(text)) return null;
  const n = BigInt(text);
  return n <= U64_MAX ? n : null;
};

/**
 * `MAJOR.MINOR.PATCH`, an optional `-pre` and `+build` (checked and dropped), an optional leading `v`, around
 * whitespace. Null when it is not a release version.
 */
export function parseVersion(text: string | null | undefined): ParsedVersion | null {
  if (typeof text !== "string") return null;
  let t = text.trim();
  if (t.startsWith("v")) t = t.slice(1);
  const plus = t.indexOf("+");
  if (plus >= 0) {
    if (!identifiers(t.slice(plus + 1))) return null;
    t = t.slice(0, plus);
  }
  const dash = t.indexOf("-");
  let pre: string[] = [];
  if (dash >= 0) {
    const p = t.slice(dash + 1);
    // A numeric identifier with a leading zero (`rc.01`) is refused, as semver and the record refuse it.
    if (!identifiers(p) || p.split(".").some((id) => LEADING_ZERO.test(id))) return null;
    pre = p.split(".");
    t = t.slice(0, dash);
  }
  const parts = t.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map(u64);
  if (nums.some((n) => n === null)) return null;
  return { major: nums[0]!, minor: nums[1]!, patch: nums[2]!, pre };
}

/** The normal form (`1.6.0`, `0.1.0-redpill.6`: no `v`, no build), or null when it is not a release version. */
export function normalizeVersion(text: string | null | undefined): string | null {
  const v = parseVersion(text);
  if (!v) return null;
  return `${v.major}.${v.minor}.${v.patch}${v.pre.length ? `-${v.pre.join(".")}` : ""}`;
}

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

function comparePre(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = u64(a[i]!);
    const y = u64(b[i]!);
    let o: number;
    if (x !== null && y !== null) o = cmp(x, y);
    else if (x !== null) o = -1;
    else if (y !== null) o = 1;
    else o = a[i]! < b[i]! ? -1 : a[i]! > b[i]! ? 1 : 0;
    if (o) return o;
  }
  return Math.sign(a.length - b.length);
}

/** Semver order: negative, zero or positive. A text that is no version sorts below every version. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  return cmp(x.major, y.major) || cmp(x.minor, y.minor) || cmp(x.patch, y.patch) || comparePre(x.pre, y.pre);
}

/** The newer of two versions, either may be missing or no version; null when neither is one. */
export function newerVersion(a: string | null | undefined, b: string | null | undefined): string | null {
  const x = normalizeVersion(a);
  const y = normalizeVersion(b);
  if (!x || !y) return x ?? y;
  return compareVersions(x, y) >= 0 ? x : y;
}

// ------------------------------------------------------------------ a release's notes

/**
 * A tag, `<` to the next `>` with no `<` between, in one pass. `<[^>]*>` tried every `<` against the rest of the line,
 * so a line of `<a` with no `>` took time on the square of its length. Tags with no `<` inside go as before; one with a
 * `<` in a quoted attribute (`<img alt="x<y">`) now leaves its letters up to that `<` (`<img alt="x`). That is only
 * what shows: every part is drawn as plain JSX text, never as HTML.
 */
const TAG = /<[^<>]*>/g;

/**
 * Where a link's URL begun at each place on a line ends, the index of its closing `)`, or -1 when it cannot end: the
 * next `)`, or, with `parens`, the first `)` that closes no `(` opened after the start, where a `(` whose next
 * parenthesis is not a `)` ends nothing. Read once, from the line's end back.
 */
function urlEnds(line: string, parens: boolean): Int32Array {
  const ends = new Int32Array(line.length + 1).fill(-1);
  // The nearest `(` or `)` after `p`.
  let next = -1;
  for (let p = line.length - 1; p >= 0; p--) {
    const c = line[p];
    if (c === ")") ends[p] = p;
    else if (c === "(" && parens) ends[p] = next >= 0 && line[next] === ")" ? ends[next + 1]! : -1;
    else ends[p] = ends[p + 1]!;
    if (c === "(" || c === ")") next = p;
  }
  return ends;
}

/**
 * A line's Markdown links and images (`[words](url)`, `![alt](url)`) as their words, exactly as
 * `/!?\[([^\]]*)\]\([^)]*\)/g` read them, or, with `parens`, as `/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g`, whose URL
 * may hold one level of balanced parentheses (`[Rust](https://en.wikipedia.org/wiki/Rust_(language))`): in time on
 * the line. Those patterns tried every `[` against the rest of the line for a `]` and then a URL's `)`, so a line of
 * `[` (or of `[a](`, or `[a]((`) with nothing to end it took time on the square of its length. Every `[` before the
 * same `]` has the same label end and the same URL, so they fail together and are read once; where they match, the
 * first of them takes the rest into its label (`[[a](x)` is `[a`), as before. Where each URL ends is read once.
 */
function linkWords(line: string, parens: boolean): string {
  let out = "";
  let from = 0;
  let ends: Int32Array | null = null;
  for (let at = line.indexOf("["); at >= 0; ) {
    const label = line.indexOf("]", at + 1);
    if (label < 0) break;
    if (line[label + 1] === "(") {
      ends ??= urlEnds(line, parens);
      const close = ends[label + 2]!;
      if (close >= 0) {
        // An image's `!` goes with it (a `[` just after a link's `)` has none).
        out += line.slice(from, line[at - 1] === "!" ? at - 1 : at) + line.slice(at + 1, label);
        from = close + 1;
        at = line.indexOf("[", from);
        continue;
      }
    }
    at = line.indexOf("[", label + 1);
  }
  return from ? out + line.slice(from) : line;
}

/**
 * A release's title as its headline is drawn: a word joiner after each hyphen inside a word, so a narrow measure never
 * leaves "multi-" at one line's end and "thread" at the next's start. No glyph, no width; a word too long for the line
 * still breaks (`overflow-wrap`).
 */
export const releaseHeadline = (title: string): string => title.replace(/(\S-)(?=\S)/g, "$1\u2060");

/** The version and its day (`_v1.6.0 — 2026-12-09_`): the row says the version, and when it was released. */
const VERSION_LINE = /^\s*_v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?\s+[—–]\s+\d{4}-\d{2}-\d{2}[^_]*_\s*$/;

/**
 * A release's notes as plain lines: the Markdown `pill-release whats-new render` writes (headings, `_v1.6.0 — day_`,
 * bullets, bold, folded `<details>` sections) without any of its marks, and without the version line the row
 * already shows. Notes that were plain lines stay as they are.
 */
export function plainNotes(notes: string | null | undefined): string[] {
  if (typeof notes !== "string") return [];
  const out: string[] = [];
  for (const raw of notes.split(/\r?\n/)) {
    if (VERSION_LINE.test(raw)) continue;
    let line = linkWords(raw, false)
      .replace(/`([^`]*)`/g, "$1")
      .replace(TAG, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/(^|\s)[_*]([^_*]+)[_*](?=\s|$|[.,;:!?])/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
    if (line) out.push(line);
  }
  return out;
}

/** An item of a release's notes: its bold lead-in (`**Title**`, "" when it has none) and its words. */
export interface NoteItem {
  lead: string;
  text: string;
}

/**
 * A release's notes as the parts Settings draws, each only words (never markup to inject): the release's headline,
 * a paragraph, a section heading, a list, and a folded group (`<details>`) with its own parts.
 */
export type NoteBlock =
  | { kind: "title"; text: string }
  | { kind: "para"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "list"; items: NoteItem[] }
  | { kind: "group"; title: string; blocks: NoteBlock[] };

/** Where a `<script>` or `<style>` opening tag starts; its name, lowercased, says which closing tag ends it. */
const SCRIPT_OPEN = /<(script|style)\b/gi;
const SCRIPT_CLOSE: Record<string, RegExp> = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };

/**
 * A line without each `<script>` or `<style>` opened and closed on it, body and all (each becomes a space), exactly as
 * `/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi` read it, in one pass. That pattern ran from every opening to the
 * line's end looking for a `>` and then a closing tag, so a line of `<script` (or of `<script>`) with nothing to end
 * it took time on the square of its length. Here the next `>` is found once for every opening it serves, and a name
 * with no closing after one opening is never looked for again: none can come after a later opening either.
 */
function dropScripts(line: string): string {
  let out = "";
  let from = 0;
  // The first `>` at or after where the last opening's name ended: `[^>]*>` ends the opening tag there.
  let gt = -1;
  const unclosed = new Set<string>();
  SCRIPT_OPEN.lastIndex = 0;
  for (let open = SCRIPT_OPEN.exec(line); open; open = SCRIPT_OPEN.exec(line)) {
    const name = open[1]!.toLowerCase();
    if (unclosed.has(name)) continue;
    if (gt < SCRIPT_OPEN.lastIndex) gt = line.indexOf(">", SCRIPT_OPEN.lastIndex);
    // No `>` left on the line: no opening tag can end, here or later.
    if (gt < 0) break;
    const closing = SCRIPT_CLOSE[name]!;
    closing.lastIndex = gt + 1;
    if (!closing.exec(line)) {
      unclosed.add(name);
      if (unclosed.size === 2) break;
      continue;
    }
    out += `${line.slice(from, open.index)} `;
    from = SCRIPT_OPEN.lastIndex = closing.lastIndex;
  }
  return from ? out + line.slice(from) : line;
}

/** A line's words without its inline marks: links and code keep their words; tags, emphasis and escapes go. */
function words(raw: string): string {
  return linkWords(dropScripts(raw), true)
    .replace(/`([^`]*)`/g, "$1")
    .replace(TAG, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)[_*]([^_*]+)[_*](?=\s|$|[.,;:!?])/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A heading's words without its closing `#`s (`## Title ##`): a run of `#` at the end goes only when a space comes
 * before it or it is all there is, so `# C#` keeps its `#` and `# ###` has no words. In time on the line, where
 * `/^(#{1,6})\s+(.*?)\s*#*\s*$/` took time on its cube for a run of spaces between two words.
 */
function headingText(body: string): string {
  const text = body.trimEnd();
  let start = text.length;
  while (start > 0 && text[start - 1] === "#") start--;
  if (start === text.length || (start > 0 && !/\s/.test(text[start - 1]!))) return text;
  return text.slice(0, start).trimEnd();
}

/** A list item's lead-in and words: `**Title**: words`, `**Title** — words`, or only words. */
function noteItem(body: string): NoteItem | null {
  // `s`, as for the bullet: without it a lone CR after many `**` took time on the square of the line.
  const m = /^\*\*(.+?)\*\*\s*(?:[:—–-]\s*)?(.*)$/s.exec(body.trim());
  if (m) {
    const lead = words(m[1]!).replace(/[:—–-]\s*$/, "").trim();
    const text = words(m[2]!);
    if (lead) return { lead, text };
  }
  const text = words(body);
  return text ? { lead: "", text } : null;
}

/** A `</details>` tag, read where `lastIndex` puts it. */
const CLOSING_AT = /<\/details\s*>/iy;

/**
 * The `</details>` tags that end a line after its words (`Words</details></details>`, spaces between allowed): the
 * line's length without them, and how many there were. Read backward from the end, each `</` looked at once, so a
 * line of many takes time on its length; re-matching `/<\/details\s*>$/` from the start after each one took time on
 * the square of it. A tag that is the whole line is never taken (the tags in front of the words are read before).
 */
function trailingCloses(line: string): { end: number; closes: number } {
  let end = line.length;
  let closes = 0;
  while (end > 0 && line[end - 1] === ">") {
    // The tag holds one `</`, its first two letters, so the last `</` before the `>` is where it would start.
    const at = line.lastIndexOf("</", end - 2);
    if (at <= 0) break;
    CLOSING_AT.lastIndex = at;
    const m = CLOSING_AT.exec(line);
    if (!m || at + m[0].length !== end) break;
    closes++;
    end = at;
    while (end > 0 && /\s/.test(line[end - 1]!)) end--;
  }
  return { end, closes };
}

/**
 * A release's notes as parts to draw: the Markdown `pill-release whats-new render` writes (`## headline`, the
 * `_v1.6.0 — day_` line the row already says, the summary, `### Highlights` with `- **Title**: words` items, and each
 * section folded in `<details><summary>`), any lighter Markdown, or plain lines (each its own paragraph). Every part
 * is only words: Markdown marks are read away, the entities `&lt;` `&gt;` `&quot;` `&#39;` and `&amp;` are read as
 * their letters (any other entity stays as written), every tag is dropped, and a `<script>` or `<style>` opened and
 * closed on one line is dropped with its body. What is left is drawn as plain JSX text, never as HTML, so even a tag
 * this misses shows as its letters and never runs.
 */
export function releaseNotes(notes: string | null | undefined): NoteBlock[] {
  if (typeof notes !== "string") return [];
  const top: NoteBlock[] = [];
  // The open groups, innermost last; parts go into the innermost one, else the top.
  const open: Array<Extract<NoteBlock, { kind: "group" }>> = [];
  const into = () => open[open.length - 1]?.blocks ?? top;
  let list: NoteItem[] | null = null;
  const add = (b: NoteBlock) => {
    list = null;
    into().push(b);
  };
  const close = () => {
    const g = open.pop();
    list = null;
    if (g && g.blocks.length) into().push(g);
  };
  /** One line's words, once its group tags are read: a rule, a heading, an item, or a paragraph. */
  const part = (line: string): void => {
    // A rule between parts says nothing.
    if (/^(?:[-*_]\s*){3,}$/.test(line)) {
      list = null;
      return;
    }
    const heading = /^(#{1,6})\s+(.*)$/s.exec(line);
    if (heading) {
      const text = words(headingText(heading[2]!));
      if (!text) return;
      // The notes' first part, at level one or two, is the release's headline.
      const first = !open.length && !top.length;
      add({ kind: first && heading[1]!.length <= 2 ? "title" : "heading", text });
      return;
    }
    // `s`: a lone CR or U+2028 in the item is read with it, never backed over, so the match takes time on the line.
    const bullet = /^(?:[-*+]|\d+[.)])\s+(.*)$/s.exec(line);
    if (bullet) {
      const item = noteItem(bullet[1]!);
      if (!item) return;
      if (!list) {
        list = [];
        into().push({ kind: "list", items: list });
      }
      list.push(item);
      return;
    }
    const text = words(line.replace(/^>\s?/, ""));
    if (text) add({ kind: "para", text });
  };
  for (const raw of notes.split(/\r?\n/)) {
    if (VERSION_LINE.test(raw)) continue;
    let line = raw.trim();
    if (!line) {
      list = null;
      continue;
    }
    // Folded groups: `<details>`, its `<summary>`, and `</details>`, alone on a line or together.
    let tagged = false;
    for (;;) {
      const opening = /^<details(?:\s[^>]*)?>/i.exec(line);
      if (opening) {
        list = null;
        open.push({ kind: "group", title: "", blocks: [] });
        line = line.slice(opening[0].length).trim();
        tagged = true;
        continue;
      }
      const summary = /^<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(line);
      if (summary) {
        const g = open[open.length - 1];
        const title = words(summary[1]!);
        if (g && !g.title) g.title = title;
        else if (title) add({ kind: "heading", text: title });
        line = line.slice(summary[0].length).trim();
        tagged = true;
        continue;
      }
      const closing = /^<\/details\s*>/i.exec(line);
      if (closing) {
        close();
        line = line.slice(closing[0].length).trim();
        tagged = true;
        continue;
      }
      break;
    }
    // `</details>` after the words on the same line (`<details><summary>Fixes</summary>Words</details>`): the words
    // go in the group, then it closes.
    const trailing = trailingCloses(line);
    let closes = trailing.closes;
    if (closes) line = line.slice(0, trailing.end);
    if (!(tagged && !line)) part(line);
    for (; closes > 0; closes--) close();
  }
  while (open.length) close();
  return top;
}

// ------------------------------------------------------------------ the reload handoff

/** Where a page about to reload into a new app says which version it ran. */
export const UPDATED_FROM_KEY = "pill:updated-from";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Written just before a reload into a newer app: the version this page ran. Nothing when it is no version. */
export function stampUpdatedFrom(version: string | null | undefined, store: Store | null = typeof sessionStorage === "undefined" ? null : sessionStorage): void {
  const v = normalizeVersion(version);
  if (!v || !store) return;
  try {
    store.setItem(UPDATED_FROM_KEY, v);
  } catch {
    // Storage refused (private mode, full): the update is shown or not by what was seen.
  }
}

/** Read once on start, and cleared: the version the page ran before it reloaded, or null. */
export function takeUpdatedFrom(store: Store | null = typeof sessionStorage === "undefined" ? null : sessionStorage): string | null {
  if (!store) return null;
  try {
    const v = store.getItem(UPDATED_FROM_KEY);
    store.removeItem(UPDATED_FROM_KEY);
    return normalizeVersion(v);
  } catch {
    return null;
  }
}
