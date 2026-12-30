// What an ask's row says under its title, so it can be decided from the list (Inbox, a project's overview, Home): what
// the answer it offers does, in the asker's own words. An approve says what it does, a choice what its recommended
// option means, a draft who it goes to and what it says, a spend how much and to whom (one approved in Link, while
// its title says that already, what it is for); an ask with none of those, its question or the first sentence of its context. One
// line, plain words, never a repeat of the title. Pure.

import type { Row } from "@pill/sync";
import { isCardApprovalPart } from "./cardApprovalKind";
import { contextOf } from "./lead";
import { openAsked } from "./quick";
import { isLinkSpendSpec, linkSpendFor, linkSpendTitled } from "./spendApproval";
import { plainMarkdownLine, plainMarkdownTitle } from "../kit/plainMarkdown";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import { labelled } from "../i18n/join";

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The longest a gist runs before its row cuts it: about two lines on a phone. */
const MOST = 180;

const QUOTE = /^ {0,3}> ?/;
/** A list item's own mark, at `lastIndex`: a bullet or a number, then a space or a tab. */
const ITEM = /(?:[-*+]|\d{1,9}[.)])(?=[ \t])/y;
/** A fence's mark, at `lastIndex`: three or more. */
const MARK = /`{3,}|~{3,}/y;

/** A fence's mark on a line: the column it stands at, whether a list item's mark is before it, and what follows it. */
type Fence = { mark: string; col: number; listed: boolean; after: string };

/**
 * The fence mark a line (its quote marks off) starts with, if any, however far in: a tab goes on to the next fourth
 * column. With `items`, list items' own marks may stand before it (`1. - ```sh`). One pass, left to right.
 */
function fenceOn(line: string, items: boolean): Fence | null {
  let at = 0;
  let col = 0;
  let listed = false;
  for (;;) {
    for (; line[at] === " " || line[at] === "\t"; at++) col += line[at] === "\t" ? 4 - (col % 4) : 1;
    ITEM.lastIndex = at;
    const item = items ? ITEM.exec(line)?.[0] : undefined;
    if (!item) break;
    at += item.length;
    col += item.length;
    listed = true;
  }
  MARK.lastIndex = at;
  const mark = MARK.exec(line)?.[0];
  return mark ? { mark, col, listed, after: line.slice(at + mark.length) } : null;
}

/**
 * Markdown without its fenced code, a blank line in each block's place, so the words on its two sides stay apart. As
 * CommonMark reads them: a backtick fence's info string holds no backtick (```` ```a_b``` ```` is code in a line), only
 * its own mark, as long or longer, closes it, and one left open ends with its quote, or with the text. One in a list, on
 * its item's own line or four columns in or more, is closed by a mark at most three columns further in than its own.
 */
function unfenced(md: string): string {
  const out: string[] = [];
  let open: { mark: string; depth: number; most: number } | null = null;
  for (const line of md.split("\n")) {
    let rest = line;
    let depth = 0;
    // Inside a fence only its own quote's marks are marks: any more are its code.
    while ((!open || depth < open.depth) && QUOTE.test(rest)) {
      rest = rest.replace(QUOTE, "");
      depth++;
    }
    if (open && depth < open.depth) open = null;
    // Inside a fence a list's marks are its code too.
    const fence = fenceOn(rest, !open);
    if (open) {
      if (fence && fence.col <= open.most && fence.mark[0] === open.mark[0] && fence.mark.length >= open.mark.length && !fence.after.trim()) open = null;
    } else if (fence && !(fence.mark[0] === "`" && fence.after.includes("`"))) {
      open = { mark: fence.mark, depth, most: fence.listed || fence.col > 3 ? fence.col + 3 : 3 };
      out.push("");
    } else out.push(line);
  }
  return out.join("\n");
}

/** Markdown read as one line of words: fenced code dropped, every other mark read as a toast reads it (`tax_rate` stays). */
export function plain(md: string): string {
  return plainMarkdownLine(unfenced(md));
}

/** The first sentence of some words; all of them when they are one. */
export function firstSentence(words: string): string {
  const m = /^(.+?[.!?])(?=\s+["'“(]?\p{Lu}|\s*$)/u.exec(words);
  return m ? m[1]! : words;
}

const cut = (words: string): string => (words.length > MOST ? `${words.slice(0, MOST - 1).trimEnd()}…` : words);
/** The same words, case and end marks aside. */
const same = (a: string, b: string): boolean => {
  const n = (s: string) => s.toLowerCase().replace(/[\s.?!:]+/g, " ").trim();
  return n(a) === n(b);
};

/** A spend's amount as the ask page says it (`Questions.tsx` `spendAmount`): given, so this stays pure. */
export type Amount = (amount: unknown, currency: string) => string;

/**
 * What answering `part` as offered does, in plain words; empty when its kind has nothing to say. `title`: its ask's.
 * Each of the asker's words is read as markdown once, before any are joined: a draft may open on a fence.
 */
function effectOf(part: Row, title: string, amount?: Amount): string {
  const s = obj(part.spec);
  switch (text(s.kind)) {
    case "approve":
      return plain(text(s.does));
    case "choice": {
      const options = Array.isArray(s.options) ? s.options.map(obj) : [];
      const rec = text(part.recommended);
      return rec ? plain(text(options.find((o) => text(o.id) === rec)?.consequence)) : "";
    }
    case "draft": {
      const to = plain(text(s.recipient)) && t("inbox.gist.to", { who: plain(text(s.recipient)) });
      const said = plain(text(s.text));
      return to && said ? labelled(to, said) : to || said;
    }
    case "spend": {
      // The hub titles a Link spend `Pay 86.00 USD to Lakeside Print` itself: the amount and payee again would say nothing.
      // Unless the request was changed since: the title keeps the old amount, so the row says the one it is for now.
      const what = isLinkSpendSpec(s) && linkSpendTitled(s, title) ? plain(linkSpendFor(s)) : "";
      if (what) return what;
      const sum = amount ? amount(s.amount, text(s.currency)) : "";
      return [sum, plain(text(s.vendor)) && t("inbox.gist.toVendor", { who: plain(text(s.vendor)) })].filter(Boolean).join(" ");
    }
    case "card_save":
      return text(s.vendor) ? t("inbox.gist.cardSave", { who: text(s.vendor) }) : "";
    case "secret":
      return plain(text(s.what));
    default:
      return "";
  }
}

/** The line under an ask's title. Empty when the title says it all. */
export function gistOf(ask: Row, amount?: Amount): string {
  const title = titleOf(ask);
  const part = openAsked(ask)[0];
  // A share's title, and what its row says in the answer's place, say it all: what allowing it does is the title again.
  if (isCardApprovalPart(part)) return "";
  const s = obj(part?.spec);
  const says = [part ? effectOf(part, text(ask.title), amount) : "", firstSentence(plain(contextOf(ask))), plain(text(s.question))];
  const line = says.find((w) => w && !same(w, title));
  return line ? cut(line) : "";
}

/** A title as a row prints it: in plain words, as its toast says it (an agent may write one in markdown). */
export const titleOf = (ask: Row): string => plainMarkdownTitle(text(ask.title)) || text(ask.title);
