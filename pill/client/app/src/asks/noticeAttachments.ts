// What a notice carries besides its words: the files pinned to it (`deliverable_pin`, 1 to 12, in the order pinned) and
// the web links posted with it (`notice_post` `links`, 1 to 12). Pure, for the Inbox's rows (`NeedsYou`,
// `MobileInbox`), Notice Focus (`NoticeView`) and the notice's sheet (`NoticeDetailSheet`) alike.

import type { Row } from "@pill/sync";

/** The most links one notice carries (`NOTICE_LINKS_MOST`, the hub's own bound). */
export const NOTICE_LINKS_MOST = 12;

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** A web address an ask or a notice may link to: `https://` or `http://` only. */
export const safeWeb = (url: unknown): string | null => {
  const u = text(url).trim();
  return /^https?:\/\/\S+$/i.test(u) ? u : null;
};

/** A web address's host (`example.com`), else nothing. */
export const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/**
 * What a link card says, line by line: its head (the title, else the host, else the address), its note, and the host
 * under them only when the head does not already say it (an untitled link, or one titled by its host, names it once).
 */
export function linkCardLines(block: { url?: unknown; title?: unknown; note?: unknown }): { head: string; note: string; host: string } | null {
  const url = safeWeb(block.url);
  if (!url) return null;
  const host = hostOf(url);
  const head = text(block.title).trim() || host || url;
  return { head, note: text(block.note).trim(), host: host && host !== head ? host : "" };
}

/** A notice's links that may be drawn (`https://` or `http://` alone), in the order posted, at most 12. */
export function noticeLinks(notice: Row | null | undefined): Row[] {
  const all = (notice as { links?: unknown } | null | undefined)?.links;
  if (!Array.isArray(all)) return [];
  return all.filter((l): l is Row => !!l && typeof l === "object" && safeWeb((l as Row).url) !== null).slice(0, NOTICE_LINKS_MOST);
}

/** What a link is called on one line: its title, else its host, else its address. */
export function linkName(link: Row): string {
  const url = safeWeb(link.url) ?? "";
  return text(link.title).trim() || hostOf(url) || url;
}

/** A count said as a token: `1 link`, `3 links`. */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * A notice's attachments as one line of its row: the first file's name (else the first link's) and short tokens after
 * it, never a sentence, joined with commas as the Inbox's meta is (`meta`). One file: its card word (`Rev 6,
 * delivered`). More: `+N more`. Files and links both: the links counted after the files (`2 links`). Links alone:
 * `+N more` past the first, else the first link's host when its title names it. Nothing attached: null. Files not
 * read yet (`undefined`): null too, so a row of links and files never shows its first link before its first file.
 */
export function noticeAttachLine(i: { files: readonly { name: string }[] | undefined; links: readonly Row[]; cardWord?: string }): { icon: "i-doc" | "i-link"; name: string; tokens: string[]; meta: string } | null {
  if (i.files === undefined) return null;
  const files = i.files.length;
  const links = i.links.length;
  if (files > 0) {
    const tokens = [files === 1 ? (i.cardWord ?? "") : `+${files - 1} more`];
    if (links > 0) tokens.push(count(links, "link", "links"));
    const kept = tokens.filter(Boolean);
    return { icon: "i-doc", name: i.files[0]!.name.trim() || "Untitled", tokens: kept, meta: kept.join(", ") };
  }
  const first = i.links[0];
  if (!first) return null;
  const name = linkName(first);
  const host = hostOf(safeWeb(first.url) ?? "");
  const tokens = links > 1 ? [`+${links - 1} more`] : host && host !== name ? [host] : [];
  return { icon: "i-link", name, tokens, meta: tokens.join(", ") };
}
