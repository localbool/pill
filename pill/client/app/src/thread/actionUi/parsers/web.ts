// A search of the web: what was asked, and the pages that came back, whether as JSON or as Exa's `Title:` / `URL:` words.

import type { ActionPresentation, ResultRow } from "../types";
import { counted } from "../words";
import { httpsHref, isCut, jsonOf, listOf, timeOf, word } from "./universal";
import type { Kept, ToolCall } from "./universal";

const day = (v: string): number | undefined => timeOf(v) ?? (/^\d{4}-\d\d-\d\d$/.test(v) ? Date.parse(v) : undefined);

function row(title: string, url: string, date: string, text: string): ResultRow | null {
  const href = httpsHref(url);
  if (!href) return null;
  const at = day(date.trim());
  const snippet = text.replace(/\s+/g, " ").trim();
  return { title: title.trim() || href, host: new URL(href).hostname.replace(/^www\./, ""), href, ...(at !== undefined ? { at } : {}), ...(snippet ? { snippet: snippet.slice(0, 280) } : {}) };
}

export function readResults(output: string): ResultRow[] {
  const list = listOf(jsonOf(output));
  const rows = list
    ? list.map((r) => row(word(r.title), word(r.url) || word(r.link), word(r.publishedDate) || word(r.date), word(r.text) || word(r.snippet) || word(r.summary)))
    : output
        .split(/^(?=Title: )/m)
        .filter((b) => b.startsWith("Title: "))
        .map((b) => {
          const f = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(b)?.[1] ?? "";
          return row(f("Title"), f("URL"), f("Published Date") || f("Published"), /^(?:Text|Highlights|Summary):([\s\S]*)$/m.exec(b)?.[1] ?? "");
        });
  return rows.filter((r) => r !== null);
}

/** A tool that searches the web, by its name, as the node tells one (`searches_the_web`, `row_hint.rs`). */
export const searchesWeb = (tool: string): boolean => /web_?search|^perplexity_search$/i.test(tool);

export function webSearch(call: ToolCall, output: string, { cut = false }: Kept = {}): Omit<ActionPresentation, "raw"> | null {
  if (!searchesWeb(call.tool)) return null;
  const query = word(call.args.query);
  const rows = readResults(output);
  if (!query || (output.trim() && !rows.length)) return null;
  // Pages cut short are shown and never counted.
  const counts = rows.length > 0 && (jsonOf(output) !== undefined || !(cut || isCut(output)));
  return { chip: counts ? { count: counted("result", rows.length) } : null, subject: { text: query, query: true }, facts: [], sections: rows.length ? [{ kind: "results", rows }] : [] };
}
