// Links between a wiki's pages (a project's or a contact's): `[[slug]]`, `[[slug|Label]]`, `[[slug#heading]]`, `[[slug#heading|Label]]`,
// Markdown links to a page (`[text](slug)`, `[text](slug#heading)`, `[text](wiki:slug)`), and links relative to the
// page they are on (`./sibling`, `../other-folder/page`, each with an optional `#heading`), resolved against the
// page's folder. Code is never a link: fenced blocks and inline code spans are found as the record finds them
// (`md/codeRanges.ts`, a port of `pill_proto::wiki::fenced_blocks` and `code_spans`). A Markdown link's words may hold
// code (``[`wiki_move`](./spec/api)``): the link is still a link, as the record's relinker reads it (it looks for the
// `](target)` in the prose, whatever the words before it). The record's `wiki_move` rewrites every form drawn here:
// `[[slug]]`, `[text](slug)`, relative links (kept relative), `[[ slug ]]` with spaces and `\|` in a table.
// Pure: no page, no record; `WikiBody` draws what this finds. Every scan is one pass over the text, each look for a
// link's close bounded to its own line and `LINK_SCAN_MOST` characters, so no page, however written, stalls a redraw.

import { SLUG_KNOWN } from "./words";
import { contactWiki, projectWiki } from "./scope";
import type { WikiScope } from "./scope";

/** A wiki as the link helpers take it: its scope, or (as before contact wikis) a project's id alone. */
const scopeOf = (wiki: WikiScope | string): WikiScope => (typeof wiki === "string" ? projectWiki(wiki) : wiki);

/** A link found in a page's words. */
export interface WikiLink {
  /** The page it names, resolved: absolute, folders and all. */
  slug: string;
  /** The heading it points at on that page, as written (`#Getting started`); null for the page's top. */
  heading: string | null;
  /** The words it shows, as written; null when it said none (`[[slug]]`). */
  label: string | null;
  /** Where it sits in the text, as UTF-16 offsets: the whole link, marks and all. */
  start: number;
  end: number;
  /** `wikilink` for `[[…]]`, `markdown` for `[text](target)`. */
  form: "wikilink" | "markdown";
}

// ------------------------------------------------------------------ code, as the record finds it

import { codeSpans, fencedBlocks } from "../md/codeRanges";

export { codeRanges, codeSpans, fencedBlocks } from "../md/codeRanges";

// ------------------------------------------------------------------ targets

/** The folder a page sits in: `foo.bar/spec/api` is in `foo.bar/spec`; a page at the top is in none (`""`). */
export const folderOf = (slug: string): string => (slug.includes("/") ? slug.slice(0, slug.lastIndexOf("/")) : "");

/**
 * A relative target (`./sibling`, `../other-folder/page`, `./`, `..`) resolved against the folder of the page it is on.
 * Null when it climbs above the wiki's top or resolves to no valid slug.
 */
export function resolveRelative(from: string, target: string): string | null {
  const parts = folderOf(from) ? folderOf(from).split("/") : [];
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  const slug = parts.join("/");
  return slug && SLUG_KNOWN.test(slug) ? slug : null;
}

const RELATIVE = /^\.\.?(\/|$)/;

/**
 * What a link's target names: a page and a heading on it, or null when it names no page (a web address, a file, a
 * picture, anything a slug can't be). `markdown`: a Markdown link's target, which may also say `wiki:slug`. A target
 * with only a heading (`#setup`) names the page it is on.
 */
export function wikiTarget(raw: string, from: string, markdown = false): { slug: string; heading: string | null } | null {
  let t = raw.trim();
  // A heading may have spaces (`[[page#Data flow]]`); a slug never does.
  if (!t || t.length > 512 || /[<>\n]/.test(t)) return null;
  if (markdown && /^wiki:/i.test(t)) t = t.slice(5);
  const hash = t.indexOf("#");
  const path = hash < 0 ? t : t.slice(0, hash);
  let heading: string | null = hash < 0 ? null : t.slice(hash + 1);
  if (heading !== null) {
    try {
      heading = decodeURIComponent(heading);
    } catch {
      /* as written */
    }
    heading = heading.trim() || null;
  }
  if (!path) return heading && from ? { slug: from, heading } : null;
  if (/\s/.test(path)) return null;
  const slug = RELATIVE.test(path) ? resolveRelative(from, path) : SLUG_KNOWN.test(path) ? path : null;
  return slug ? { slug, heading } : null;
}

/**
 * A `[[…]]` link's inside, as `pill_proto::wiki::relink_prose` reads it: the target, then `|` and its words. In a
 * table's cell the bar is written `\|`, so it does not end the cell: the same, and a `\|` in the words is a bar.
 */
function wikilinkBody(body: string): { target: string; label: string | null } {
  const bar = body.indexOf("|");
  if (bar < 0) return { target: body, label: null };
  const target = body.slice(0, bar);
  return { target: target.endsWith("\\") ? target.slice(0, -1) : target, label: body.slice(bar + 1).replaceAll("\\|", "|") };
}

/** The most a link's close is looked for past its opening, on its own line (`LINK_SCAN_MOST`). */
const LINK_SCAN_MOST = 512;

/** Where each position's next `mark` (one or two characters) starts, read once from the end: -1 when there is none. */
function nextOf(text: string, mark: string): Int32Array {
  const out = new Int32Array(text.length + 1);
  let next = -1;
  out[text.length] = -1;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === mark[0] && (mark.length === 1 || text[i + 1] === mark[1])) next = i;
    out[i] = next;
  }
  return out;
}

/**
 * For each `[`, the `]` that closes it on its own line, the brackets between balanced and a `\` escaping the mark after
 * it; -1 when none does. One pass with a stack.
 */
function closers(text: string): Int32Array {
  const out = new Int32Array(text.length).fill(-1);
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && text[i + 1] !== "\n") i++;
    else if (c === "\n") open.length = 0;
    else if (c === "[") open.push(i);
    else if (c === "]" && open.length) out[open.pop()!] = i;
  }
  return out;
}

/**
 * What stands for each character of an inline code span while a stretch is read for links: never one of the marks a
 * link is made of, nor a line break, nor anything a slug or a heading may hold. So code is never a link, nor any part
 * of one's target, while the words of a Markdown link may hold code.
 */
const CODE = "\u0001";

/**
 * The links in one stretch of prose (no fenced block in it), offsets from `base`. `text`: the stretch with its inline
 * code spans masked (`CODE`); `shown`: as written, where a link's words are read from.
 */
function linksIn(text: string, base: number, from: string, out: WikiLink[], shown = text): void {
  if (!text.includes("[")) return;
  const nl = nextOf(text, "\n");
  const close2 = nextOf(text, "]]");
  const paren = nextOf(text, ")");
  const closer = closers(text);
  /** Where `mark` next is from `at`, when it is whole on `at`'s line within `LINK_SCAN_MOST`; else -1. */
  const onLine = (at: number, next: Int32Array, len: number): number => {
    if (at > text.length) return -1;
    const found = next[at]!;
    const line = nl[at]! < 0 ? text.length : nl[at]!;
    return found >= 0 && found + len <= Math.min(line, at + LINK_SCAN_MOST) ? found : -1;
  };
  /** `[words](target)` opening at `i`: where its words close and the whole of it ends, or null. */
  const mdLink = (i: number): { close: number; end: number } | null => {
    const close = closer[i]!;
    if (close < 0 || close - i > LINK_SCAN_MOST || text[close + 1] !== "(") return null;
    const end = onLine(close + 2, paren, 1);
    return end >= 0 ? { close, end } : null;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[" && text[i + 1] === "[") {
      const end = onLine(i + 2, close2, 2);
      const body = end >= 0 ? text.slice(i + 2, end) : "";
      if (end >= 0 && !body.includes("[") && !body.includes(CODE)) {
        const { target, label } = wikilinkBody(body);
        const t = wikiTarget(target, from);
        if (t) {
          // `![[page]]` (an embed, as other wikis write it) is a link here, never a picture.
          const embed = i > 0 && text[i - 1] === "!" && text[i - 2] !== "\\";
          out.push({ ...t, label: label?.trim() || null, start: base + i - (embed ? 1 : 0), end: base + end + 2, form: "wikilink" });
          i = end + 2;
          continue;
        }
      }
    }
    if (c === "!" && text[i + 1] === "[" && text[i + 2] !== "[") {
      // A picture (`![alt](src)`) is left whole: nothing in its words or its source is a link.
      const img = mdLink(i + 1);
      i = img ? img.end + 1 : i + 1;
      continue;
    }
    if (c === "[") {
      const md = mdLink(i);
      if (md) {
        const inner = text.slice(md.close + 2, md.end);
        const cut = inner.search(/\s/);
        const t = inner.includes(CODE) ? null : wikiTarget(cut < 0 ? inner : inner.slice(0, cut), from, true);
        // A link to a page; or one to anywhere else (the web, a file), left whole so that nothing in its words or its
        // address is read as a link of its own (`[x](https://h/[[a]])`, `[see [[a]]](https://x)`).
        if (t) out.push({ ...t, label: shown.slice(i + 1, md.close), start: base + i, end: base + md.end + 1, form: "markdown" });
        i = md.end + 1;
        continue;
      }
    }
    i++;
  }
}

/** Every link to a wiki page in a page's words, in order; none in code. `from`: the slug of the page they are on. */
export function wikiLinks(body: string, from: string): WikiLink[] {
  const out: WikiLink[] = [];
  // Fenced blocks are left out; in the prose between, inline code is masked, not cut out, so a link's words may hold it.
  const prose = (text: string, base: number) => {
    const spans = codeSpans(text);
    if (!spans.length) return linksIn(text, base, from, out);
    let masked = "";
    let at = 0;
    for (const [a, b] of spans) {
      masked += text.slice(at, a) + text.slice(a, b).replace(/[^\n]/g, CODE);
      at = b;
    }
    linksIn(masked + text.slice(at), base, from, out, text);
  };
  let at = 0;
  for (const [a, b] of fencedBlocks(body)) {
    prose(body.slice(at, a), at);
    at = b;
  }
  prose(body.slice(at), at);
  return out;
}

// ------------------------------------------------------------------ headings

/**
 * A heading's anchor, the same however it was written: lowercase, letters, digits, `-` and `_` kept, spaces as `-`,
 * everything else dropped (`Getting Started!` and `getting-started` are one). Rendered headings carry it and a link's
 * `#heading` is read through it.
 */
export function headingId(text: string): string {
  return text
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .slice(0, 120);
}

/**
 * Anchors for headings in the order they come, a repeat numbered as GitHub numbers it (`github-slugger`): `setup`,
 * `setup-1`; and never one already given, so `Setup, Setup, Setup 1` is `setup`, `setup-1`, `setup-1-1`.
 */
export function headingIds(texts: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return texts.map((t) => {
    const base = headingId(t) || "section";
    let id = base;
    while (seen.has(id)) {
      const n = seen.get(base)! + 1;
      seen.set(base, n);
      id = `${base}-${n}`;
    }
    seen.set(id, 0);
    return id;
  });
}

// ------------------------------------------------------------------ the app's addresses for them

/** The fragment a link to a page that is not there carries: drawn as broken, a tap offers to make it. */
export const MISSING_HASH = "#pill-wiki-new:";
/** The fragment a link to a heading on the same page carries: a tap scrolls to it. */
export const ANCHOR_HASH = "#pill-wiki-at:";

/**
 * A page's address in the app: `#/p/<project>/wiki/<slug>` (a contact's wiki: `#/assistant/wiki/<contact>/<slug>`), a
 * heading after it as one more part, marked with `#` (`%23setup`) so it is never read as one of the app's own screens
 * (`/new`, `/board`).
 */
export function pageHref(wiki: WikiScope | string, slug: string, heading: string | null): string {
  const s = scopeOf(wiki);
  const top = s.kind === "project" ? `#/p/${encodeURIComponent(s.project)}/wiki` : `#/assistant/wiki/${encodeURIComponent(s.contact)}`;
  return `${top}/${encodeURIComponent(slug)}${heading ? `/${encodeURIComponent(`#${headingId(heading)}`)}` : ""}`;
}

/** What a link's address names, when it is one `pageHref` (or a missing or same-page link) made. */
export function hrefTarget(href: string): { kind: "page"; scope: WikiScope; slug: string; heading: string | null } | { kind: "missing"; slug: string } | { kind: "anchor"; heading: string } | null {
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return null;
    }
  };
  if (href.startsWith(MISSING_HASH)) {
    const slug = dec(href.slice(MISSING_HASH.length));
    return slug && SLUG_KNOWN.test(slug) ? { kind: "missing", slug } : null;
  }
  if (href.startsWith(ANCHOR_HASH)) {
    const heading = dec(href.slice(ANCHOR_HASH.length));
    return heading ? { kind: "anchor", heading } : null;
  }
  const m = /^#\/(?:p\/([^/]+)\/wiki|assistant\/wiki\/([^/]+))\/([^/]+)(?:\/([^/]+))?$/.exec(href);
  if (!m) return null;
  const project = m[1] ? dec(m[1]) : null;
  const contact = m[2] ? dec(m[2]) : null;
  const slug = dec(m[3]!);
  const part = m[4] ? dec(m[4]) : null;
  if (m[4] && !part?.startsWith("#")) return null;
  const heading = part ? part.slice(1) : null;
  const scope = project ? projectWiki(project) : contact ? contactWiki(contact) : null;
  return scope && slug && SLUG_KNOWN.test(slug) ? { kind: "page", scope, slug, heading: heading || null } : null;
}

/** A label as Markdown link text: the marks that would end or open a link escaped, and a bar, so a table keeps its cell. */
const escapeLabel = (s: string) => s.replace(/[\\[\]|]/g, (c) => `\\${c}`);

/**
 * A page's words with every wiki link made a Markdown link the app opens in place: to a live page, its address; to a
 * heading on this page, the same-page fragment; to a page that is not there, the missing-page fragment. A `[[…]]` with
 * no label shows the page's title when it is known (`title`), else its slug. Code is left as written.
 */
export function linkify(body: string, from: string, wiki: WikiScope | string, title: (slug: string) => string | null): string {
  const links = wikiLinks(body, from);
  if (!links.length) return body;
  let out = "";
  let at = 0;
  for (const l of links) {
    out += body.slice(at, l.start);
    at = l.end;
    const known = title(l.slug);
    // A Markdown link's words are Markdown already; a `[[…]]`'s are plain text.
    const here = l.slug === from && !!l.heading;
    const said = l.label?.trim() ? l.label : null;
    // Unlabelled: a heading on this page by its words; another page by its title (and the heading on it).
    const plain = here ? l.heading! : (known ?? l.slug) + (l.heading ? ` § ${l.heading}` : "");
    const words = said !== null ? (l.form === "markdown" ? said : escapeLabel(said)) : escapeLabel(plain);
    const href =
      here
        ? ANCHOR_HASH + encodeURIComponent(headingId(l.heading!))
        : known === null
          ? MISSING_HASH + encodeURIComponent(l.slug)
          : pageHref(wiki, l.slug, l.heading);
    out += `[${words}](${href})`;
  }
  return out + body.slice(at);
}

// ------------------------------------------------------------------ backlinks

/** What backlinks need of a page. */
export interface Linked {
  slug?: unknown;
  title?: unknown;
  body?: unknown;
  archived?: unknown;
}

/** A page's links as last read: the words they were read from, and the pages they name. */
export interface LinksRead {
  body: string;
  to: ReadonlySet<string>;
}
/**
 * Every page's links as last read, by wiki and page (`scopeKey\0slug`): one entry a page, replaced in place when its
 * words change, so a page edited while it is open keeps one copy of its words here, never one per edit.
 */
export type LinkMemo = Map<string, LinksRead>;

/**
 * The live pages (not archived) whose words link to `slug`, the page itself left out, in title order. Each page's
 * links are read once per body (`memo`, kept by the caller across calls, for `wiki`: a `scopeKey`), so a list redrawn as one
 * page changes reads only that one again; a page archived or gone is let go of the memo.
 */
export function backlinks<P extends Linked>(pages: readonly P[], slug: string, memo?: LinkMemo, wiki = ""): P[] {
  const out: P[] = [];
  const live = new Set<string>();
  for (const p of pages) {
    const at = typeof p.slug === "string" ? p.slug : "";
    if (!at || p.archived === true) continue;
    live.add(at);
    if (at === slug) continue;
    const body = typeof p.body === "string" ? p.body : "";
    const key = `${wiki}\u0000${at}`;
    let read = memo?.get(key);
    if (!read || read.body !== body) {
      read = { body, to: new Set(wikiLinks(body, at).map((l) => l.slug)) };
      memo?.set(key, read);
    }
    if (read.to.has(slug)) out.push(p);
  }
  if (memo) {
    const mine = `${wiki}\u0000`;
    for (const key of memo.keys()) if (key.startsWith(mine) && !live.has(key.slice(mine.length))) memo.delete(key);
  }
  const name = (p: P) => (typeof p.title === "string" && p.title) || String(p.slug);
  return out.sort((a, b) => name(a).localeCompare(name(b)));
}

// ------------------------------------------------------------------ "On this page" (slice Wiki 5)

/** One entry of "On this page": a heading's words as drawn, its anchor and its level (2 or 3). */
export interface OutlineEntry {
  text: string;
  id: string;
  level: number;
}

/** A heading as the page drew it: its words, its tag's level, and whether it sits in a quote or a callout. */
export interface DrawnHeading {
  text: string;
  level: number;
  quoted: boolean;
}

/**
 * The anchors for a page's drawn headings, every one counted in page order so repeats are numbered as the record
 * numbers them (`headingIds`), and "On this page" from the same pass (Review 1 P1-4, P2-2): the page's own headings at
 * levels 1 to 3, leaving out those inside a quote or a callout. Read from what was drawn, never from the Markdown, so an
 * entry always names a heading that is there, by the anchor it carries, and no pattern runs over the page's words.
 */
export function markHeadings(drawn: readonly DrawnHeading[]): { ids: string[]; outline: OutlineEntry[] } {
  const ids = headingIds(drawn.map((h) => h.text));
  const outline: OutlineEntry[] = [];
  drawn.forEach((h, i) => {
    const text = h.text.trim();
    if (h.quoted || h.level > 3 || !text) return;
    outline.push({ text, id: ids[i]!, level: h.level <= 2 ? 2 : 3 });
  });
  return { ids, outline };
}

/** Whether two outlines say the same: the page publishes a new one only when it changed. */
export const sameOutline = (a: readonly OutlineEntry[], b: readonly OutlineEntry[]): boolean =>
  a.length === b.length && a.every((h, i) => h.id === b[i]!.id && h.text === b[i]!.text && h.level === b[i]!.level);
