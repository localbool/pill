// What a page of the record is written in, as every screen that draws one reads it: a web page (`html`), plain text
// (`text`), or Markdown (anything else, as pages have always been read). A web page is drawn in its own sandboxed frame
// (`viz/HtmlView`) and plain text as it is: neither is ever read as Markdown, which would show a page's styles and
// script as numbered code, paragraphs and bullets.

export type NormalizedPageKind = "html" | "text" | "markdown";

const HTML = new Set(["html", "htm", "text/html"]);
const TEXT = new Set(["text", "plain", "txt", "text/plain"]);

/** A page's kind, from the kind itself or the page (its `kind`). */
export function pageKindOf(kindOrPage: unknown): NormalizedPageKind {
  const raw = kindOrPage && typeof kindOrPage === "object" ? (kindOrPage as { kind?: unknown }).kind : kindOrPage;
  const k = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (HTML.has(k)) return "html";
  if (TEXT.has(k)) return "text";
  return "markdown";
}

/** A view's id (`viz/view.ts` `readView`: letters, digits, `_`, `-` and `.`, at most 80) for a version of a page. */
export function pageViewId(page: string, version: number): string {
  const id = `${page}-v${version}`.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80);
  return id || "page";
}
