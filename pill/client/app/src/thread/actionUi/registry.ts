// What an action is drawn as: the first parser that knows its call, else the universal reading. Null only where there is
// nothing to read (no detail kept): the line opens to what it always did.

import type { ActionDetail } from "../blocks";
import { isBoilerplate } from "../actionLanguage";
import { isCodeModeCall } from "../codeMode";
import { EDITS, codeSearch, commandRun, fileChange } from "./parsers/coding";
import { githubList } from "./parsers/github";
import { message } from "./parsers/messaging";
import { answerOf, argOf, bag, countOf, flagFacts, flagOf, isSecret, jqColumns, labelOf, readCall, scopeOf, shellLine, typedOf, wordsOf } from "./parsers/universal";
import type { Call } from "./parsers/universal";
import { webSearch } from "./parsers/web";
import { boardPost, jobStart } from "./parsers/workspace";
import type { ActionFactsIn, ActionPresentation, Fact } from "./types";

type Shown = Omit<ActionPresentation, "raw">;

/** The most the node keeps of what a script's step returned, and of a subagent's (`CODE_MODE_OUTPUT_BYTES`, `TRACE_TEXT_BYTES`, `entries.rs`): cut there with no word of it. */
export const STEP_BYTES = 2 * 1024;
export const TRACE_BYTES = 16 * 1024;
/** Whether an answer stands at the size it was cut to: less than one character short of it. */
export const cutTo = (text: string | null | undefined, most: number): boolean => !!text && text.length * 3 > most - 4 && new TextEncoder().encode(text).length > most - 4;

function known(call: Call, output: string, state: string, exit: number | null): Shown | null {
  if (call.kind === "cli") return githubList(call, output) ?? message(call, output, state);
  return fileChange(call) ?? codeSearch(call, output) ?? webSearch(call, output) ?? message(call, output, state) ?? boardPost(call, output) ?? jobStart(call, state) ?? commandRun(call, output, exit);
}

/** An argument short enough to be read at a glance. */
const SHORT_MOST = 80;
/** The engine's own kinds of call on files, whose path a bar over the drawer says (`files`, Thread.tsx). */
const ON_FILES = /^(?:read_?file|read)$/i;

function anyCall(call: Call, output: string, cut: boolean): Shown {
  const answer = answerOf(output, call.kind === "cli" ? jqColumns(flagOf(call, "jq") || flagOf(call, "q")) : [], { cut, read: call.kind === "cli" || !!call.server });
  const count = answer.count ? countOf(call.kind === "cli" ? call.words : [call.tool], answer.count) : "";
  const target = call.kind === "cli" ? scopeOf(call) : "";
  const chip = count || target ? { ...(target ? { target } : {}), ...(count ? { count } : {}) } : null;
  // What every row says alike is said once, beside their count, less what the call itself asked for.
  const tally = (given: Fact[]) => (count ? [count, ...answer.same.filter((f) => !given.some((g) => g.v === f.v)).map((f) => `${f.k} ${f.v}`)] : []);
  if (call.kind === "cli") {
    const given = flagFacts(call);
    const words = wordsOf(call);
    return { chip, subject: words ? { text: words, mono: true, command: true } : null, facts: given, tally: tally(given), sections: answer.sections };
  }
  const onFile = ON_FILES.test(call.tool) || EDITS.test(call.tool);
  const facts: Fact[] = [];
  const long: Fact[] = [];
  for (const [k, v] of Object.entries(call.args)) {
    if (k === "kind" || v === null || v === undefined || v === "" || isSecret(k) || isBoilerplate(k, v) || (onFile && /^(?:path|paths|file_path)$/.test(k))) continue;
    const s = argOf(v);
    if (s) (s.length <= SHORT_MOST && !s.includes("\n") ? facts : long).push({ k: labelOf(k), v: s });
  }
  return { chip, subject: call.tool && !onFile ? { text: call.tool, mono: true, command: true } : null, facts, tally: tally(facts), sections: [...(long.length ? [{ kind: "facts" as const, rows: long }] : []), ...answer.sections] };
}

/** `cut`: what is kept of its answer stops at a size, with no word of it (a script's step, a subagent's). */
export function present(item: ActionFactsIn, detail: ActionDetail | null | undefined, cut = false): ActionPresentation | null {
  if (!detail || detail.input === undefined || detail.input === null) return null;
  const call = readCall(detail.input, item.integration);
  if (!call) return null;
  // A script's own call shows its source, and its steps are lines of their own (`ScriptSource`, Thread.tsx).
  if (call.kind === "tool" && isCodeModeCall(call.tool, { input: detail.input })) return null;
  const state = item.state ?? "done";
  const failed = state === "failed";
  const exit = typeof detail.exit_code === "number" ? detail.exit_code : null;
  const given = detail.output ?? "";
  // A command that failed is drawn whole, though an integration's program is what it ran: it was typed in a shell. What
  // any other failed call printed is why it failed, said once over the view (`ActionView`), never read as an answer.
  const run = typedOf(detail.input);
  const typed = run ? commandRun({ kind: "tool", server: "", tool: "exec", args: { command: run } }, given, exit) : null;
  // With nothing printed its exit is the reason, and is not said beside it again.
  const shown = failed && typed ? { ...typed, facts: given.trim() ? typed.facts : [] } : (known(call, failed ? "" : given, state, exit) ?? anyCall(call, failed ? "" : given, cut));
  const command = call.kind === "cli" ? shellLine([call.program, ...call.argv]) : run || null;
  // An argument of several lines (a patch, a post) is Raw as it was written: in JSON it is one line of `\n`.
  const args = call.kind === "cli" ? { integration: call.integration, args: call.argv } : call.args;
  const written = call.kind === "cli" ? [] : Object.entries(call.args).flatMap(([k, v]) => (typeof v === "string" && v.includes("\n") ? [{ k: labelOf(k), v }] : []));
  const rest = Object.fromEntries(Object.entries(args).filter(([k, v]) => k !== "kind" && !(typeof v === "string" && v.includes("\n"))));
  return { ...shown, chip: failed ? null : shown.chip, raw: { command, input: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "", written } };
}
