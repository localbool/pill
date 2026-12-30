// What an action is drawn as: the first parser that knows its call, else the universal reading. Null only where there is
// nothing to read (no detail kept): the line opens to what it always did.

import type { ActionDetail } from "../blocks";
import { codeSearch, commandRun, fileChange } from "./parsers/coding";
import { githubList } from "./parsers/github";
import { message } from "./parsers/messaging";
import { answerOf, countOf, flagFacts, flagOf, jqColumns, labelOf, readCall, scopeOf, shellLine, word } from "./parsers/universal";
import type { Call } from "./parsers/universal";
import { webSearch } from "./parsers/web";
import { boardPost, jobStart } from "./parsers/workspace";
import type { ActionFactsIn, ActionPresentation, Fact } from "./types";

type Shown = Omit<ActionPresentation, "raw">;

function known(call: Call, output: string, state: string, exit: number | null): Shown | null {
  if (call.kind === "cli") return githubList(call, output) ?? message(call, output, state);
  return fileChange(call) ?? codeSearch(call, output) ?? webSearch(call, output) ?? message(call, output, state) ?? boardPost(call, output) ?? jobStart(call, state) ?? commandRun(call, output, exit);
}

/** An argument short enough to be read at a glance. */
const SHORT_MOST = 80;

function anyCall(call: Call, output: string): Shown {
  const answer = answerOf(output, call.kind === "cli" ? jqColumns(flagOf(call, "jq")) : []);
  const count = answer.count ? countOf(call.kind === "cli" ? call.words : [call.tool], answer.count) : "";
  const target = call.kind === "cli" ? scopeOf(call) : "";
  const chip = count || target ? { ...(target ? { target } : {}), ...(count ? { count } : {}) } : null;
  // What every row says alike is said once, beside their count, less what the call itself asked for.
  const tally = (given: Fact[]) => (count ? [count, ...answer.same.filter((f) => !given.some((g) => g.v === f.v)).map((f) => `${f.k} ${f.v}`)] : []);
  if (call.kind === "cli") {
    const given = flagFacts(call);
    return { chip, subject: { text: call.words.join(" "), mono: true, command: true }, facts: given, tally: tally(given), sections: answer.sections };
  }
  const facts: Fact[] = [];
  const long: Fact[] = [];
  for (const [k, v] of Object.entries(call.args)) {
    if (k === "kind" || v === null || v === undefined || v === "") continue;
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    (s.length <= SHORT_MOST && typeof v !== "object" ? facts : long).push({ k: labelOf(k), v: s });
  }
  return { chip, subject: call.tool ? { text: call.tool, mono: true, command: true } : null, facts, tally: tally(facts), sections: [...(long.length ? [{ kind: "facts" as const, rows: long }] : []), ...answer.sections] };
}

export function present(item: ActionFactsIn, detail: ActionDetail | null | undefined): ActionPresentation | null {
  if (!detail || detail.input === undefined || detail.input === null) return null;
  const call = readCall(detail.input, item.integration);
  if (!call) return null;
  const state = item.state ?? "done";
  const failed = state === "failed";
  // What a failed call printed is why it failed, said once over the view (`ActionView`), never read as an answer.
  const output = failed ? "" : (detail.output ?? "");
  const exit = typeof detail.exit_code === "number" ? detail.exit_code : null;
  const shown = known(call, output, state, exit) ?? anyCall(call, output);
  const command = call.kind === "cli" ? shellLine([call.program, ...call.argv]) : call.tool === "exec" ? word(call.args.command) : null;
  // An argument of several lines (a patch, a post) is Raw as it was written: in JSON it is one line of `\n`.
  const args = call.kind === "cli" ? { integration: call.integration, args: call.argv } : call.args;
  const written = call.kind === "cli" ? [] : Object.entries(call.args).flatMap(([k, v]) => (typeof v === "string" && v.includes("\n") ? [{ k: labelOf(k), v }] : []));
  const rest = Object.fromEntries(Object.entries(args).filter(([k, v]) => k !== "kind" && !(typeof v === "string" && v.includes("\n"))));
  return { ...shown, chip: failed ? null : shown.chip, raw: { command, input: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "", written } };
}
