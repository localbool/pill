// A file changed, code searched, a command run. A patch's lines carry the file's own numbers only where the patch says
// them (`@@ -61,7 +61,16 @@`): an edit given as its words before and after has none, so none are drawn.

import { parsePatch } from "../../../md/patch";
import type { ActionPresentation, MatchFile } from "../types";
import { counted, exitSaid, say } from "../words";
import { isCut, word } from "./universal";
import type { Bag, Kept, ToolCall } from "./universal";

/** `before` and `after` as one hunk, the lines both share at either end kept as context. */
export function patchOf(before: string, after: string): string {
  const a = before ? before.replace(/\n$/, "").split("\n") : [];
  const b = after ? after.replace(/\n$/, "").split("\n") : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let foot = 0;
  while (foot < a.length - head && foot < b.length - head && a[a.length - 1 - foot] === b[b.length - 1 - foot]) foot++;
  const lines = [...a.slice(0, head).map((l) => ` ${l}`), ...a.slice(head, a.length - foot).map((l) => `-${l}`), ...b.slice(head, b.length - foot).map((l) => `+${l}`), ...(foot ? a.slice(-foot).map((l) => ` ${l}`) : [])];
  return `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n${lines.join("\n")}`;
}

/** The patch's first `most` lines, its last hunk's header counted again for what is left of it. */
export function clipPatch(patch: string, most: number): string {
  let left = most;
  const out: string[] = [];
  for (const h of parsePatch(patch)) {
    if (left <= 0) break;
    const lines = h.lines.slice(0, left);
    left -= lines.length;
    const was = lines.filter((l) => l.kind !== "+").length;
    const is = lines.filter((l) => l.kind !== "-").length;
    out.push(`@@ -${h.oldStart},${was} +${h.newStart},${is} @@`, ...lines.map((l) => `${l.kind}${l.text}`));
  }
  return out.join("\n");
}

/** The tools that change a file. */
export const EDITS = /^(?:edit_?file|write_?file|apply_?patch|edit|write|str_replace)$/i;

/** Whether the node cut what a script's or a subagent's edit was given (`clip_input`, `entries.rs`): each text it cut ends in `…`, and what it left out is counted under one. */
const clipped = (a: Bag): boolean => a["\u2026"] !== undefined || ["patch", "diff", "patchText", "old_string", "new_string", "content"].some((k) => word(a[k]).endsWith("\u2026"));

/**
 * `kept`: what the call was given may have been cut. A change is counted only from all of it, else as `delta` says, which
 * the node read before the cut. A new file's first lines are shown, and an edit cut on either side is left to its words:
 * lines it lost would read as lines taken out.
 */
export function fileChange(call: ToolCall, kept = false, delta?: { added: number; removed: number }): Omit<ActionPresentation, "raw"> | null {
  if (!EDITS.test(call.tool)) return null;
  const a: Bag = call.args;
  const given = word(a.patch) || word(a.diff) || word(a.patchText);
  const path = word(a.path) || word(a.file_path) || (Array.isArray(a.paths) && a.paths.length === 1 ? word(a.paths[0]) : "");
  // Several files in one patch: each is a chip of its own already, and NA-2 gives each its own change.
  if (!path || /^\*\*\* /m.test(given) || (given.match(/^\+\+\+ /gm)?.length ?? 0) > 1) return null;
  const numbered = /^@@ -\d/m.test(given);
  const old = word(a.old_string);
  const now = word(a.new_string) || word(a.content);
  const short = kept && clipped(a);
  if (short && (given || old || word(a.new_string))) return null;
  const patch = numbered ? given : old || now ? patchOf(old, now) : "";
  const lines = parsePatch(patch).flatMap((h) => h.lines);
  if (!lines.length) return null;
  return {
    chip: short ? (delta ? { delta } : null) : { delta: { added: lines.filter((l) => l.kind === "+").length, removed: lines.filter((l) => l.kind === "-").length } },
    subject: { text: path, mono: true },
    facts: [],
    sections: [{ kind: "diff", path, patch, numbered, lines: lines.length }],
  };
}

/** `path:line:text`, as grep and ripgrep print it, gathered by file. */
export function readMatches(output: string): MatchFile[] | null {
  const files = new Map<string, MatchFile>();
  const lines = output.split("\n").filter((l) => l.trim());
  for (const l of lines) {
    const m = /^([^:\s][^:]*):(\d+)[:-](.*)$/.exec(l);
    if (!m) return null;
    const f = files.get(m[1]!) ?? { path: m[1]!, lines: [] };
    f.lines.push({ n: Number(m[2]), text: m[3]! });
    files.set(f.path, f);
  }
  return files.size ? [...files.values()] : null;
}

/** A tool that searches code, by its name. */
export const searchesCode = (tool: string): boolean => /^(?:search|grep)$/i.test(tool);

export function codeSearch(call: ToolCall, output: string, { cut = false }: Kept = {}): Omit<ActionPresentation, "raw"> | null {
  if (!searchesCode(call.tool)) return null;
  const query = word(call.args.pattern) || word(call.args.query);
  // Cut to a size, its last line is half of one; what is left is shown and never counted.
  const files = readMatches(cut ? output.slice(0, output.lastIndexOf("\n") + 1) : output);
  const counts = !!files && !cut && !isCut(output);
  // Nothing back yet, or nothing found and nothing said: what was looked for, all the same.
  if (!query || (!files && output.trim())) return null;
  const total = (files ?? []).reduce((n, f) => n + f.lines.length, 0);
  const path = word(call.args.path);
  return {
    chip: counts ? { count: counted("match", total) } : null,
    subject: { text: query, mono: true, query: true },
    facts: path ? [{ k: say("thread.native.fact.in"), v: path, mono: true }] : [],
    ...(files && counts ? { tally: [counted("match", total), counted("file", files.length)] } : {}),
    sections: files ? [{ kind: "matches", query, files, total }] : [],
  };
}

/** A command and what it printed. One that failed is this too, its exit beside why: the output is what a reader opens it for. */
export function commandRun(call: ToolCall, output: string, exit: number | null): Omit<ActionPresentation, "raw"> | null {
  if (call.tool !== "exec") return null;
  const command = word(call.args.command);
  if (!command) return null;
  return { chip: exit ? { count: exitSaid(exit) } : null, subject: null, facts: exit ? [{ v: exitSaid(exit) }] : [], status: exit === 0 ? "exit 0" : undefined, sections: [{ kind: "console", command, output }] };
}
