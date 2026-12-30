// Any call, read without knowing its tool: what it ran (an integration's program and its words, or a tool and its
// arguments), what it was given as short facts, and what came back as the shape it already has (a list, a record, tab
// separated rows, words). Pure and defensive: an answer cut short by the hub or in no shape known here is words.

import type { Fact, Section, TableCol } from "../types";
import { W } from "../words";

export type Bag = Record<string, unknown>;
export const bag = (v: unknown): Bag | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null);
export const word = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** An address a member may be sent to: `https:` with a host, nothing else. */
export function httpsHref(v: unknown): string {
  try {
    const u = new URL(word(v).trim());
    return u.protocol === "https:" && u.hostname ? u.href : "";
  } catch {
    return "";
  }
}

// ------------------------------------------------------------------------------------------------------- the call

export interface CliCall {
  kind: "cli";
  program: string;
  integration: string;
  profile: string;
  argv: string[];
  /** The words before its first flag, and any after that belong to none (`pr list`, `message send <raw>`). */
  words: string[];
  flags: Array<[name: string, value: string | true]>;
}
export interface ToolCall {
  kind: "tool";
  server: string;
  tool: string;
  args: Bag;
}
export type Call = CliCall | ToolCall;

/** The program an integration's calls run, where it is not the integration's own name. */
const PROGRAM: Readonly<Record<string, string>> = { github: "gh", cloudflare: "cf", emails: "himalaya", imessage: "imsg" };
const INTEGRATION: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(PROGRAM).map(([i, p]) => [p, i]));

/** One letter flags whose long name every program here shares. */
const SHORT: Readonly<Record<string, string>> = { R: "repo", L: "limit", s: "state" };
/** Flags that take no value, though a word may follow them. */
const SWITCHES = new Set(["draft", "web", "all", "recursive", "force", "yes", "watch", "paginate", "no-cli-pager", "no-color", "dry-run"]);

/** A command line as its words, or null where the shell does more than run one program. */
export function shellWords(command: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let on = false;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(command[i + 1] ?? "")) cur += command[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      on = true;
    } else if (c === "\\") {
      cur += command[++i] ?? "";
      on = true;
    } else if (/\s/.test(c)) {
      if (on) out.push(cur);
      cur = "";
      on = false;
    } else if (/[|&;<>`$()]/.test(c)) return null;
    else {
      cur += c;
      on = true;
    }
  }
  if (quote) return null;
  if (on) out.push(cur);
  return out;
}

/** Words as a command to paste. */
export const shellLine = (argv: readonly string[]): string => argv.map((a) => (/^[\w@%+=:,./#-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(" ");

function cli(integration: string, argv: string[], profile = ""): CliCall {
  const words: string[] = [];
  const flags: CliCall["flags"] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const long = /^--?([A-Za-z][\w-]*)(?:=([\s\S]*))?$/.exec(a);
    if (!long) {
      words.push(a);
      continue;
    }
    const name = SHORT[long[1]!] ?? long[1]!;
    const next = argv[i + 1];
    if (long[2] !== undefined) flags.push([name, long[2]]);
    else if (next === undefined || SWITCHES.has(name) || /^--?[A-Za-z]/.test(next)) flags.push([name, true]);
    else {
      flags.push([name, next]);
      i++;
    }
  }
  return { kind: "cli", program: PROGRAM[integration] ?? integration, integration, profile, argv, words, flags };
}

/** What a call ran, out of whatever wrapped it (`integration_exec`, `tool_run`, a harness's MCP envelope, a shell). */
export function readCall(input: unknown, integration = ""): Call | null {
  const call = bag(input);
  if (!call) return null;
  if (call.kind === "exec") {
    const argv = shellWords(word(call.command));
    const program = argv?.[0] ?? "";
    const known = INTEGRATION[program] ?? (integration && program === integration ? integration : "");
    return argv && known ? cli(known, argv.slice(1)) : { kind: "tool", server: "", tool: "exec", args: call };
  }
  let tool = word(call.tool) || word(call.name) || word(call.kind);
  let args = bag(call.input) ?? call;
  const server = word(call.server);
  for (let depth = 0; depth < 3 && /(?:^|_)(?:tool_run|call_mcp_tool)$/.test(tool); depth++) {
    tool = word(args.name) || word(args.ToolName) || word(args.tool);
    args = bag(args.args) ?? bag(args.arguments) ?? bag(args.Arguments) ?? {};
  }
  tool = tool.replace(/^(?:mcp__\w+?__|pill[._:]\s*)/, "");
  if (tool === "integration_exec" && Array.isArray(args.args)) return cli(word(args.integration), args.args.map(word), word(args.profile));
  return { kind: "tool", server, tool, args };
}

export const flagOf = (c: CliCall, name: string): string => {
  const f = c.flags.find(([k]) => k === name);
  return f && f[1] !== true ? f[1] : "";
};

/** Flags that shape an answer rather than ask for it: said in Raw alone. */
const PLUMBING = new Set(["json", "jq", "q", "format", "output", "o", "template", "t", "query", "color", "no-color", "paginate", "no-cli-pager", "quiet", "per-page", "page"]);

const ACRONYMS: ReadonlySet<string> = new Set(["id", "ttl", "url", "ip", "arn", "cpu", "dns", "api", "cidr", "vpc", "sha", "os"]);
/** A key as a label: `headRefName` is "Head ref name", `ttl` "TTL". */
export function labelOf(key: string): string {
  const words = key.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase().split(/\s+/);
  const said = words.map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(" ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** What a command was asked, as facts: its flags less the plumbing and those `skip` names, and the profile it ran as. */
export function flagFacts(c: CliCall, skip: readonly string[] = []): Fact[] {
  const out: Fact[] = [];
  for (const [k, v] of c.flags) {
    if (PLUMBING.has(k) || skip.includes(k)) continue;
    out.push(v === true ? { v: labelOf(k) } : { k: labelOf(k), v });
  }
  if (c.profile) out.push({ k: "Profile", v: c.profile });
  return out;
}

/** Flags that say which of a member's own places a call was about: safe on a folded line, first that is given. */
const SCOPES = ["zone", "repo", "project", "app", "cluster", "namespace", "profile", "region", "environment", "env"];
/** Where a call ran, for its folded line. Never a person's number or address, nor an id nobody reads. */
export function scopeOf(c: CliCall): string {
  for (const k of SCOPES) {
    const v = flagOf(c, k);
    if (v && v.length <= 40 && !/@|\d{5,}/.test(v) && !OPAQUE.test(v)) return v;
  }
  return "";
}

const LISTS = /^(?:list|ls|get|describe|search|find|show)$/;
/** What a list is of, in the command's own word (`dns records list`, `describe-instances`, `list_issues`), counted. */
export function countOf(words: readonly string[], n: number): string {
  const at = words.findIndex((w) => LISTS.test(w));
  const said = at < 0 ? (words.map((w) => /^(?:list|describe|get|search)[-_](.+)$/.exec(w)?.[1]).find(Boolean) ?? "") : at > 0 ? words[at - 1]! : (words[1] ?? "");
  const noun = said.replace(/[-_]+/g, " ").toLowerCase();
  if (!/^[a-z]{3,}(?: [a-z]+)*$/.test(noun)) return W.rows(n);
  const one = /ies$/.test(noun) ? noun.replace(/ies$/, "y") : /(?:ss|x|ch|sh)es$/.test(noun) ? noun.slice(0, -2) : /[^s]s$/.test(noun) ? noun.slice(0, -1) : noun;
  const many = one !== noun ? noun : /[^aeiou]y$/.test(one) ? one.replace(/y$/, "ies") : /(?:s|x|ch|sh)$/.test(one) ? `${one}es` : `${one}s`;
  return W.of(n, one, many);
}

// ------------------------------------------------------------------------------------------------------- the answer

/** An answer's JSON, when all of it is. */
export function jsonOf(text: string): unknown {
  const s = text.trim();
  if (!/^[[{]/.test(s)) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

const isBags = (v: unknown): v is Bag[] => Array.isArray(v) && v.length > 0 && v.every((x) => bag(x));

/** The records an answer holds: itself, or the one list inside its envelope (`{ result: […] }`, `{ Buckets: […] }`). */
export function listOf(v: unknown): Bag[] | null {
  if (isBags(v)) return v;
  const b = bag(v);
  if (!b) return null;
  for (const k of ["result", "results", "items", "data", "nodes", "rows"]) if (isBags(b[k])) return b[k];
  const lists = Object.values(b).filter(isBags);
  return lists.length === 1 && Object.values(b).filter((x) => x !== null && typeof x === "object").length === 1 ? lists[0]! : null;
}

/** The names of the columns a `--jq '… | [.number, .title] | @tsv'` writes, in order; "" for one it does not name. */
export function jqColumns(jq: string): string[] {
  const inner = /\[((?!\])[\s\S]*)\]\s*\|\s*@(?:tsv|csv)/.exec(jq.replace(/^[^[]*\.\[\]/, ""))?.[1];
  if (!inner) return [];
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === '"' && inner[i - 1] !== "\\") quote = !quote;
    if (!quote && /[([{]/.test(c)) depth++;
    if (!quote && /[)\]}]/.test(c)) depth--;
    if (!quote && depth === 0 && c === ",") {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts.map((p) => /\.([A-Za-z_]\w*)/.exec(p)?.[1] ?? "");
}

/** Tab separated rows, two columns or more and as many in each; `names` for them where the command says. */
export function tabRows(text: string, names: readonly string[] = []): Bag[] | null {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (!lines.length) return null;
  const cells = lines.map((l) => l.split("\t"));
  const n = cells[0]!.length;
  if (n < 2 || cells.some((c) => c.length !== n)) return null;
  return cells.map((c) => Object.fromEntries(c.map((v, i) => [names.length === n && names[i] ? names[i]! : `#${i}`, v])));
}

export const TIME = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/;
export const timeOf = (v: unknown): number | undefined => {
  const at = typeof v === "string" && TIME.test(v) ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? at : undefined;
};

/** A value as a cell says it; null for one with too much in it for a cell. */
function cell(v: unknown): string | null {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? W.yes : W.no;
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.every((x) => typeof x === "string" || typeof x === "number") ? v.join(", ") : null;
  const b = v as Bag;
  return word(b.name) || word(b.login) || word(b.title) || (Object.keys(b).length ? null : "");
}

/** An id nobody reads: a hash, a UUID, an ARN. */
const OPAQUE = /^(?:[0-9a-f]{24,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|arn:\S+)$/i;
const NAMES = /^(?:name|title|subject|summary|key|label|bucket|domain|host|\w+name)$/i;
const KINDS = /^(?:type|kind|status|state|priority|severity)$/i;
const ADDRESS = /^(?:[\w-]+(?:\.[\w-]+)+|[\da-f:]*:[\da-f:]+)\.?$/i;
const COLUMNS_MOST = 6;

/**
 * Records as a table a person scans: the column that names each first, then its kind, times last, six at most. An id
 * nobody reads and a value with a record inside are left to Raw; what every row says alike is said once, as a fact.
 */
export function tableOf(rows: Bag[]): { section: Extract<Section, { kind: "table" }>; same: Fact[] } | null {
  const keys = [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))];
  const same: Fact[] = [];
  const cols: Array<TableCol & { rank: number; cells: string[] }> = [];
  for (const [at, key] of keys.entries()) {
    const values = rows.map((r) => r[key]);
    const cells = values.map(cell);
    if (cells.some((c) => c === null)) continue;
    const said = cells as string[];
    const some = said.filter(Boolean);
    if (!some.length || some.every((c) => OPAQUE.test(c))) continue;
    const flag = values.every((v) => typeof v === "boolean" || v === null || v === undefined);
    // A yes or no every row says alike tells none of them apart.
    if (rows.length > 1 && flag && new Set(said).size === 1) continue;
    if (rows.length > 1 && !flag && some.length === said.length && new Set(said).size === 1) {
      same.push({ k: labelOf(key), v: said[0]! });
      continue;
    }
    const times = some.every((c) => TIME.test(c));
    const num = !times && some.every((c) => /^-?[\d,.]+%?$/.test(c) && !ADDRESS.test(c));
    cols.push({ key, label: key.startsWith("#") ? "" : times ? labelOf(key).replace(/ (?:on|at)$/i, "") : labelOf(key), time: times, num, mono: some.some((c) => ADDRESS.test(c)), flag, rank: (NAMES.test(key) ? 0 : KINDS.test(key) ? 100 : times ? 300 : 200) + at / keys.length, cells: said });
  }
  if (!cols.length) return null;
  cols.sort((a, b) => a.rank - b.rank);
  // One time says when: the one it last changed at, else the last given.
  const times = cols.filter((c) => c.rank >= 300);
  const when = times.find((c) => /modif|updat|chang|last/i.test(c.key)) ?? times.at(-1);
  const kept = [...cols.filter((c) => c.rank < 300).slice(0, when ? COLUMNS_MOST - 1 : COLUMNS_MOST), ...(when ? [when] : [])];
  return { section: { kind: "table", cols: kept.map(({ key, label, num, mono, flag, time }) => ({ key, label, num, mono, flag, time })), rows: rows.map((_, i) => kept.map((c) => c.cells[i]!)) }, same: same.slice(0, 3) };
}

/** A name a machine gave (`AIDAEXAMPLE7QX2:release`): one long word of capitals and digits, set as the ids beside it are. */
const TOKEN = /^(?=\S*\d)(?=\S*[A-Z])[\w:./+=-]{12,}$/;

/** A single record as facts: what a person can read of it, a record inside it left to Raw. */
export function factsOf(b: Bag, most = 12): Fact[] {
  const out: Fact[] = [];
  for (const [k, v] of Object.entries(b)) {
    const c = cell(v);
    if (c) out.push({ k: labelOf(k), v: c, mono: OPAQUE.test(c) || ADDRESS.test(c) || /^\d{9,}$/.test(c) || (TOKEN.test(c) && !TIME.test(c)) });
  }
  return out.slice(0, most);
}

/** What came back, as the shape it has. */
export function answerOf(text: string, columns: readonly string[] = []): { sections: Section[]; same: Fact[]; count: number } {
  const said = text.trim();
  if (!said) return { sections: [], same: [], count: 0 };
  const json = jsonOf(said);
  const rows = listOf(json) ?? (json === undefined ? tabRows(said, columns) : null);
  const table = rows && tableOf(rows);
  if (rows && table) return { sections: [table.section], same: table.same, count: rows.length };
  const one = bag(json);
  const facts = one ? factsOf(bag(one.result) ?? one) : [];
  if (facts.length) return { sections: [{ kind: "facts", rows: facts }], same: [], count: 0 };
  return { sections: [{ kind: "text", text: json === undefined ? said : JSON.stringify(json, null, 2) }], same: [], count: 0 };
}
