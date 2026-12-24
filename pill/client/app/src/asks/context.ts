// An ask as words in a message (Discuss): what Hive reads with the member's own words, so it
// knows which ask he means and what it says, and can change it.

import type { Row } from "@pill/sync";
import { splitAttached } from "../attach/format";
import { str } from "../ui";
import { options, question } from "./AskCard";
import { messages } from "./Draft";

const quote = (text: string) =>
  text
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");

/** The ask, by its title and id, then each part: its question, its options, a draft as it reads now. */
export function askContext(ask: Row): string {
  const out = [`About the ask “${str(ask.title)}” (${str(ask.id)}):`];
  for (const p of (ask.parts as Row[] | undefined) ?? []) {
    const s = (p.spec ?? {}) as Row;
    if (s.kind === "draft") {
      const ms = messages(str(ask.id), p);
      out.push(`Draft to ${str(s.recipient)}${ms.length > 1 ? `, as ${ms.length} messages` : ""}:`);
      out.push(ms.map(quote).join("\n>\n"));
      continue;
    }
    const q = question(p);
    if (q) out.push(`- ${q}`);
    for (const o of options(p)) out.push(`  - ${str(o.label) || str(o.id)}${str(o.consequence) ? `: ${str(o.consequence)}` : ""}`);
  }
  return out.join("\n");
}

/**
 * Strips the appended askContext block from a user message when the thread renders the ask natively. What the hub lists
 * after the whole message (`splitAttached`: the comments, references and files it carried, and the preview drawn before
 * the hub's copy comes, `previewAttached`) is no part of the ask: it stays, after a blank line, so its chips are drawn.
 */
export function stripAskContext(text: string, askId: string): string {
  const { text: words, block } = splitAttached(text);
  const cut = cutAskContext(words, askId);
  if (cut === null) return text;
  return [cut, block].filter(Boolean).join("\n\n");
}

/** The words before the askContext block, or `null` when they carry none. */
function cutAskContext(text: string, askId: string): string | null {
  // The block begins "About the ask “<title>” (<id>):" on a line of its own; the title may itself run over lines,
  // so the start is the last "About the ask " line before the id, not the line the id is on.
  const needle = `(${askId}):`;
  const idx = text.lastIndexOf(needle);
  if (idx < 0) return null;
  const head = "About the ask “";
  let start = text.lastIndexOf(head, idx);
  while (start > 0 && text[start - 1] !== "\n") start = text.lastIndexOf(head, start - 1);
  if (start < 0) return null;
  return text.slice(0, start).trimEnd();
}
