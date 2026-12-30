// `gh pr list` and `gh issue list`, however they were asked to answer: `--json` records, the rows a `--jq … | @tsv`
// writes, or gh's own tab separated list. A column no command names is read by what is in it.

import type { ActionPresentation, Hue, RecordRow } from "../types";
import { counted, say } from "../words";
import { bag, flagFacts, flagOf, httpsHref, isCut, jqColumns, jsonOf, listOf, scopeOf, tabRows, timeOf, word } from "./universal";
import type { Bag, CliCall, Kept } from "./universal";

type State = "open" | "draft" | "merged" | "closed";
const stateSaid = (s: State): string => say(`thread.native.state.${s}`);
const GLYPH: Readonly<Record<State, [icon: string, hue: Hue]>> = { open: ["i-pr", "go"], draft: ["i-pr-draft", "rest"], merged: ["i-pr-merged", "done"], closed: ["i-pr-closed", "stop"] };
const ISSUE: Readonly<Record<State, [icon: string, hue: Hue]>> = { ...GLYPH, open: ["i-ring", "go"], closed: ["i-check", "done"] };
const ORDER: readonly State[] = ["open", "draft", "merged", "closed"];

/** `owner/name`, neither of them `.` or `..`: as a link they would lead somewhere else. */
const isRepo = (repo: string): boolean => /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.split("/").some((part) => /^\.{1,2}$/.test(part));
const SHA = /^(?=.*\d)[0-9a-f]{7,40}$/;
/** gh's own list, piped: number, title, branch, state, created. */
const PLAIN = ["number", "title", "headRefName", "state", "createdAt"];

interface Read {
  number: string;
  title: string;
  state: State;
  sha: string;
  at?: number;
  href: string;
}

function readRecord(r: Bag): Read | null {
  let number = word(r.number);
  let title = word(r.title);
  let state = word(r.state).toLowerCase();
  let draft = r.isDraft === true;
  let sha = "";
  let at = timeOf(r.mergedAt) ?? timeOf(r.closedAt) ?? timeOf(r.updatedAt) ?? timeOf(r.createdAt);
  let longest = "";
  for (const [k, v] of Object.entries(r)) {
    const s = word(v).trim();
    if (!s) continue;
    if (/^(?:open|closed|merged|draft)$/i.test(s)) state = k === "state" && state ? state : s.toLowerCase();
    else if (k === "isDraft" && s === "true") draft = true;
    else if (s === "true" || s === "false") continue;
    else if (!number && /^#?\d{1,7}$/.test(s)) number = s;
    else if (k !== "number" && k !== "title" && SHA.test(s)) sha ||= s.slice(0, 7);
    else if (at === undefined && timeOf(s) !== undefined) at = timeOf(s);
    else if (k.startsWith("#") && s.length > longest.length && s.includes(" ")) longest = s;
  }
  title ||= longest;
  number = number.replace(/^#/, "");
  // It becomes part of an address, so it is a number and nothing else.
  if (!/^\d{1,7}$/.test(number) || !title) return null;
  const known: State = draft || state === "draft" ? "draft" : state === "merged" || (!state && r.mergedAt) ? "merged" : state === "closed" ? "closed" : "open";
  return { number, title, state: known, sha, at, href: httpsHref(r.url) };
}

export function githubList(call: CliCall, output: string, { cut = false, part = false }: Kept = {}): Omit<ActionPresentation, "raw"> | null {
  const [noun, verb] = call.words;
  if (call.program !== "gh" || (noun !== "pr" && noun !== "issue") || verb !== "list") return null;
  const repo = flagOf(call, "repo");
  const columns = jqColumns(flagOf(call, "jq") || flagOf(call, "q"));
  if (part && output.trim()) return null;
  const json = jsonOf(output);
  const from = listOf(json) ?? (cut || isCut(output) ? null : tabRows(output, columns.length ? columns : PLAIN)) ?? [];
  const read = from.map((r) => readRecord(bag(r)!)).filter((r) => r !== null);
  // One row it cannot read is a list it cannot read: the universal view says it whole.
  if (from.length && read.length !== from.length) return null;
  if (output.trim() && !from.length && !Array.isArray(json)) return null;
  const marks = noun === "pr" ? GLYPH : ISSUE;
  const path = noun === "pr" ? "pull" : "issues";
  const rows: RecordRow[] = read.map((r) => ({
    glyph: marks[r.state][0],
    hue: marks[r.state][1],
    id: `#${r.number}`,
    title: r.title,
    state: stateSaid(r.state),
    ...(r.sha ? { code: r.sha } : {}),
    ...(r.at !== undefined ? { at: r.at } : {}),
    ...(r.href || isRepo(repo) ? { href: r.href || `https://github.com/${repo}/${path}/${r.number}` } : {}),
  }));
  const tally = ORDER.flatMap((s) => {
    const n = read.filter((r) => r.state === s).length;
    return n ? [say(`thread.native.tally.${s}`, { n })] : [];
  });
  const count = counted(noun, rows.length);
  const target = scopeOf(call);
  return {
    chip: target || rows.length ? { ...(target ? { target } : {}), ...(rows.length ? { count } : {}) } : null,
    subject: repo ? { text: repo, ...(isRepo(repo) ? { href: `https://github.com/${repo}` } : {}) } : null,
    facts: flagFacts(call, ["repo"]),
    tally: tally.length > 1 ? tally : rows.length ? [count] : [],
    sections: rows.length ? [{ kind: "records", rows }] : [],
  };
}
