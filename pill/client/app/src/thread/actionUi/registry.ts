// What an action is drawn as: the first parser that knows its call, else the universal reading. Null only where there is
// nothing to read (no detail kept): the line opens to what it always did.

import type { ActionDetail } from "../blocks";
import { isBoilerplate } from "../actionLanguage";
import { isCodeModeCall } from "../codeMode";
import { EDITS, codeSearch, commandRun, fileChange, searchesCode } from "./parsers/coding";
import { githubList } from "./parsers/github";
import { message } from "./parsers/messaging";
import { answerOf, argOf, bag, countOf, fills, flagFacts, flagOf, isSecret, jqColumns, labelOf, ranOf, readCall, scopeOf, shellLine, typedOf, unboxed, word, wordsOf } from "./parsers/universal";
import type { Call, Kept, Ran } from "./parsers/universal";
import { searchesWeb, webSearch } from "./parsers/web";
import { boardPost, jobStart } from "./parsers/workspace";
import type { ActionFactsIn, ActionPresentation, Fact, RowChip, Section } from "./types";
import { exitSaid } from "./words";

type Shown = Omit<ActionPresentation, "raw">;

/** The most the node keeps of what a script's step returned, and of a subagent's (`CODE_MODE_OUTPUT_BYTES`, `TRACE_TEXT_BYTES`, `entries.rs`): cut there with no word of it. */
export const STEP_BYTES = 2 * 1024;
export const TRACE_BYTES = 16 * 1024;
/** Whether an answer stands at the size it was cut to: less than one character short of it. */
export const cutTo = (text: string | null | undefined, most: number): boolean => !!text && fills(text, most);

function known(call: Call, output: string, state: string, exit: number | null, how: Kept, kept: boolean, delta: RowChip["delta"]): Shown | null {
  if (call.kind === "cli") return githubList(call, output, how) ?? message(call, output, state);
  return fileChange(call, kept, delta) ?? codeSearch(call, output, how) ?? webSearch(call, output, how) ?? message(call, output, state) ?? boardPost(call, output) ?? jobStart(call, state) ?? commandRun(call, output, exit);
}

/** An argument short enough to be read at a glance. */
const SHORT_MOST = 80;
/** The engine's own kinds of call on files, whose path a bar over the drawer says (`files`, Thread.tsx). */
const ON_FILES = /^(?:read_?file|read)$/i;

/** Whether a tool was asked to look for something: what came back in no shape of a search's is not counted as a list. */
const looked = (call: Call): boolean => call.kind === "tool" && ((searchesWeb(call.tool) && !!word(call.args.query)) || (searchesCode(call.tool) && !!(word(call.args.pattern) || word(call.args.query))));

function anyCall(call: Call, output: string, how: Kept): Shown {
  const answer = answerOf(output, call.kind === "cli" ? jqColumns(flagOf(call, "jq") || flagOf(call, "q")) : [], { ...how, read: call.kind === "cli" || !!call.server });
  const count = answer.count && !looked(call) ? countOf(call, answer.count) : "";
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

/** An integration's program that ended badly, or was stopped, though its call went well: what it said of that first, then what it was asked. */
function endedBadly(shown: Shown, ran: Ran): Shown {
  const said = [ran.stderr, ran.stdout].map((s) => s.trimEnd()).filter((s) => s.trim());
  const target = shown.chip?.target;
  const count = ran.exit && ran.exit > 0 ? exitSaid(ran.exit) : "";
  return {
    ...shown,
    chip: target || count ? { ...(target ? { target } : {}), ...(count ? { count } : {}) } : null,
    facts: [...(ran.exit ? [{ v: exitSaid(ran.exit) }] : []), ...shown.facts],
    tally: [],
    status: undefined,
    sections: [...said.map((text): Section => ({ kind: "text", text })), ...shown.sections],
  };
}

/** One that went well and printed no answer: where it put it, or what it said beside it. */
function besides(shown: Shown, ran: Ran): Shown {
  if (ran.file) return { ...shown, sections: [...shown.sections, { kind: "facts", rows: [{ k: labelOf("output_file"), v: ran.file, mono: true }] }] };
  return !shown.sections.length && ran.stderr.trim() ? { ...shown, sections: [{ kind: "text", text: ran.stderr.trimEnd() }] } : shown;
}

/**
 * `most`: the most bytes that are kept of its answer, cut there with no word of it (`STEP_BYTES`, `TRACE_BYTES`). What such
 * a call was given is cut too where it is long. Left out for a line of the thread's own, kept whole.
 */
export function present(item: ActionFactsIn, detail: ActionDetail | null | undefined, most?: number): ActionPresentation | null {
  if (!detail || detail.input === undefined || detail.input === null) return null;
  const call = readCall(detail.input, item.integration);
  if (!call) return null;
  // A script's own call shows its source, and its steps are lines of their own (`ScriptSource`, Thread.tsx).
  if (call.kind === "tool" && isCodeModeCall(call.tool, { input: detail.input })) return null;
  const state = item.state ?? "done";
  const failed = state === "failed";
  const kept = most !== undefined;
  const run = typedOf(detail.input);
  const given = unboxed(detail.output ?? "");
  // What Pill's own tool says of a program it ran, opened: what it printed is the answer, and how it ended is not.
  const ran = call.kind === "cli" && !run && !failed ? ranOf(given) : null;
  const output = failed ? "" : ran ? unboxed(ran.stdout) : given;
  const how: Kept = { cut: ran ? ran.cut : kept && cutTo(detail.output, most), part: !!ran && (ran.truncated || ran.exit === null) };
  const exit = ran ? ran.exit : typeof detail.exit_code === "number" ? detail.exit_code : null;
  const bad = !failed && call.kind === "cli" && (ran ? ran.exit !== 0 : !!exit);
  const reading = (): Shown => known(call, bad ? "" : output, bad ? "failed" : state, exit, how, kept, item.delta) ?? anyCall(call, bad ? "" : output, how);
  // A command that ended badly is drawn whole, though an integration's program is what it ran: it was typed in a shell.
  // What any other failed call printed is why it failed, said once over the view (`ActionView`), never read as an answer.
  const typed = run && (failed || bad) ? commandRun({ kind: "tool", server: "", tool: "exec", args: { command: run } }, given, exit) : null;
  let shown: Shown;
  if (typed && failed)
    // With nothing printed its exit is the reason, and is not said beside it again.
    shown = { ...typed, facts: given.trim() ? typed.facts : [] };
  else if (typed) {
    const target = reading().chip?.target;
    shown = { ...typed, chip: { ...(target ? { target } : {}), ...typed.chip } };
  } else if (ran) shown = bad ? endedBadly(reading(), ran) : besides(reading(), ran);
  else shown = reading();
  // An edit whose words were cut is its words, and its lines as they were counted before that.
  if (kept && item.delta && call.kind === "tool" && EDITS.test(call.tool) && !shown.chip) shown = { ...shown, chip: { delta: item.delta } };
  const command = call.kind === "cli" ? shellLine([call.program, ...call.argv]) : run || null;
  // An argument of several lines (a patch, a post) is Raw as it was written: in JSON it is one line of `\n`.
  const args = call.kind === "cli" ? { integration: call.integration, args: call.argv } : call.args;
  const written = call.kind === "cli" ? [] : Object.entries(call.args).flatMap(([k, v]) => (typeof v === "string" && v.includes("\n") ? [{ k: labelOf(k), v }] : []));
  const rest = Object.fromEntries(Object.entries(args).filter(([k, v]) => k !== "kind" && !(typeof v === "string" && v.includes("\n"))));
  // So is what a program printed, and the rest of what is said of its run is beside it.
  const printed = ran ? { output: ran.stdout, errors: ran.stderr, rest: Object.keys(ran.rest).length ? JSON.stringify(ran.rest, null, 2) : "" } : undefined;
  return { ...shown, chip: failed ? null : shown.chip, raw: { command, input: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "", written, ...(printed ? { printed } : {}) } };
}
