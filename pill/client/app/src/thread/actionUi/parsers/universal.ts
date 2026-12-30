// Any call, read without knowing its tool: what it ran (an integration's program and its words, or a tool and its
// arguments), what it was given as short facts, and what came back as the shape it already has (a list, a record, tab
// or comma separated rows, columns set by spaces, Markdown, words). Pure and defensive: an answer cut short or in no
// shape known here is words, and nothing is counted that is not all there.
//
// The node reads the same calls for a folded line's chip (`crates/node/src/row_hint.rs`), and one table of cases holds
// the two alike (`row_hint_cases.json`): a flag, a noun or an envelope learnt here is learnt there too.

import type { Fact, Section, TableCol } from "../types";
import { counted, say } from "../words";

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

/**
 * The program an integration's calls run, where it is not the integration's own name (`runtime.command` of its manifest,
 * held to all of them by `test/action-ui-universal.test.mjs`): Raw's command is one to paste.
 */
export const PROGRAM: Readonly<Record<string, string>> = {
  "alibaba-cloud": "aliyun", "apple-calendar": "ical", "apple-notes": "memo", "apple-reminders": "remindctl",
  "australia-legislation": "pill-legal", azure: "az", beancount: "bean-query", bitwarden: "bw", blender: "ba",
  bruno: "bru", cadquery: "cq-cli", "canada-laws": "pill-legal", cloudflare: "cf", comfyui: "comfy", contabo: "cntb",
  digitalocean: "doctl", "dropbox-sign": "pill-dropbox-sign", emails: "himalaya", "eur-lex": "pill-legal",
  "european-law": "pill-legal", "figma-code-connect": "figma", forgejo: "tea", foundry: "forge", gcp: "gcloud",
  github: "gh", gitlab: "glab", gleif: "pill-legal", "gltf-tools": "gltf-transform", "google-places": "goplaces",
  "hetzner-cloud": "hcloud", huggingface: "hf", imagemagick: "magick", imessage: "imsg", "japan-laws": "pill-legal",
  jupyter: "jupyter-nbconvert", kicad: "kicad-cli", "korea-law": "pill-legal", "lean4": "lean", linode: "linode-cli",
  mustang: "java", "ncbi-datasets": "datasets", notesmd: "notesmd-cli", openbao: "bao", opencolorio: "ociocheck",
  opentimelineio: "otiotool", opentofu: "tofu", planetscale: "pscale", proxmox: "pc", quickbooks: "pill-quickbooks",
  "scancode-toolkit": "scancode", "stripe-link": "link-cli", "taiwan-laws": "pill-legal",
  "tesseract-ocr": "tesseract", "uk-legislation": "pill-legal", "uruguay-impo": "pill-legal", vultr: "vultr-cli",
  "whisper-cpp": "whisper-cli", "women-business-law": "pill-legal", "wp-cli": "wp", "yara-x": "yr",
  "your-browser": "bsk", zendesk: "zdk", "zoho-cliq": "pill-zoho-cliq",
};
/** The programs a shell is read for as their integration is, by the name they are run by. */
const IN_SHELL: Readonly<Record<string, string>> = { gh: "github", cf: "cloudflare", himalaya: "emails", imsg: "imessage" };
/** A custom plugin's program is not known here: its own name is the last of its id (`com.example.desk`). */
const programOf = (integration: string): string => (Object.hasOwn(PROGRAM, integration) ? PROGRAM[integration]! : (integration.split(".").pop() ?? integration));

/** One letter flags by their long name, where their program is known to mean that by them. */
const SHORT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  github: { R: "repo", L: "limit", s: "state" },
  gitlab: { R: "repo" },
  kubectl: { n: "namespace" },
  helm: { n: "namespace" },
  argocd: { n: "namespace" },
  flyctl: { a: "app" },
  heroku: { a: "app" },
};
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
  // Its program's name said again before its words is no word of them.
  const program = programOf(integration);
  if (argv[0] === program && argv.length > 1) argv = argv.slice(1);
  const short = Object.hasOwn(SHORT, integration) ? SHORT[integration]! : {};
  const words: string[] = [];
  const flags: CliCall["flags"] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const long = /^--?([A-Za-z][\w-]*)(?:=([\s\S]*))?$/.exec(a);
    if (!long) {
      words.push(a);
      continue;
    }
    const name = short[long[1]!] ?? long[1]!;
    const next = argv[i + 1];
    if (long[2] !== undefined) flags.push([name, long[2]]);
    else if (next === undefined || SWITCHES.has(name) || /^--?[A-Za-z]/.test(next)) flags.push([name, true]);
    else {
      flags.push([name, next]);
      i++;
    }
  }
  return { kind: "cli", program, integration, profile, argv, words, flags };
}

/** Tools that run a shell, by the names harnesses with no kind of their own for it give them. */
const SHELLS = /^(?:run_command|run_terminal_cmd|run_shell_command|bash|shell)$/i;
/** The command a call typed in a shell, else "". */
export function typedOf(input: unknown): string {
  const call = bag(input);
  if (!call) return "";
  if (call.kind === "exec") return word(call.command);
  const args = call.kind === "unknown" && SHELLS.test(word(call.name)) ? bag(call.input) : null;
  return args ? word(args.command) || word(args.CommandLine) : "";
}

/** What a call ran, out of whatever wrapped it (`integration_exec`, `tool_run`, a harness's MCP envelope, a shell). */
export function readCall(input: unknown, integration = ""): Call | null {
  const call = bag(input);
  if (!call) return null;
  const typed = typedOf(call);
  if (typed || call.kind === "exec") {
    const argv = shellWords(typed);
    const program = argv?.[0] ?? "";
    const known = (Object.hasOwn(IN_SHELL, program) ? IN_SHELL[program] : undefined) ?? (integration && program === integration ? integration : "");
    return argv && known ? cli(known, argv.slice(1)) : { kind: "tool", server: "", tool: "exec", args: { ...call, command: typed } };
  }
  let tool = word(call.tool) || word(call.name) || word(call.kind);
  let args = bag(call.input) ?? call;
  const server = word(call.server);
  for (let depth = 0; depth < 3 && /(?:^|_)(?:tool_run|call_mcp_tool)$/.test(tool); depth++) {
    tool = word(args.name) || word(args.ToolName) || word(args.tool);
    // Arguments a model sent as their own JSON are the object they are.
    const given = [args.args, args.arguments, args.Arguments, args.input].find((v) => v !== undefined && v !== null);
    args = bag(typeof given === "string" ? jsonOf(given) : given) ?? {};
  }
  tool = tool.replace(/^(?:mcp__\w+?__|pill[._:]\s*)/, "");
  if (tool === "integration_exec" && Array.isArray(args.args)) return cli(word(args.integration).trim().replace(/^dev\.pill\./, "").toLowerCase(), args.args.map(word), word(args.profile));
  return { kind: "tool", server, tool, args };
}

export const flagOf = (c: CliCall, name: string): string => {
  const f = c.flags.find(([k]) => k === name);
  return f && f[1] !== true ? f[1] : "";
};

/** Flags that shape an answer rather than ask for it: said in Raw alone. */
const PLUMBING = new Set(
  ("json jq q format output o template t query color no-color paginate no-cli-pager quiet per-page page page-size page-token max-width no-headers no-header no-pager pretty compact raw plain csv tsv " +
    "output-format jsonpath verbose debug silent header H preview hostname config no-input non-interactive no-prompt").split(" "),
);
/** What names a key, a token or a password: its value is never drawn as a fact, whoever wrote it there. */
const SECRET = /(?:^|[\s_-])(?:token|secret|password|passwd|passphrase|passcode|(?:api|access|private|secret|signing)[\s_-]?key|credentials?|auth|authorization|bearer|cookie|otp)$/i;
export const isSecret = (key: string): boolean => SECRET.test(key.replace(/([a-z\d])([A-Z])/g, "$1-$2"));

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
    if (PLUMBING.has(k) || skip.includes(k) || isSecret(k)) continue;
    out.push(v === true ? { v: labelOf(k) } : { k: labelOf(k), v });
  }
  if (c.profile) out.push({ k: say("thread.native.fact.profile"), v: c.profile });
  return out;
}

/** The most of a command's own words its drawer says: past it, or at one that is a whole text, they stop. */
const WORDS_MOST = 80;
/** A command's words, as what its drawer is about. A letter given as a word is no word of it. */
export function wordsOf(c: CliCall): string {
  let said = "";
  for (const w of c.words) {
    if (/\n/.test(w) || said.length + w.length > WORDS_MOST) return said ? `${said} \u2026` : "";
    said = said ? `${said} ${w}` : w;
  }
  return said;
}

/** An argument of a tool's, as a value a person reads: a list of words as words, a record inside it a key at a time. */
export function argOf(v: unknown): string {
  if (typeof v === "boolean") return v ? say("thread.native.yes") : say("thread.native.no");
  if (v === null || typeof v !== "object") return String(v);
  const plain = (x: unknown) => typeof x === "string" || typeof x === "number";
  if (Array.isArray(v)) return v.every(plain) ? v.join(", ") : JSON.stringify(v);
  const all = Object.entries(v as Bag);
  return all.length && all.every(([k, x]) => (plain(x) || typeof x === "boolean") && !isSecret(k)) ? all.map(([k, x]) => `${labelOf(k)}: ${argOf(x)}`).join(", ") : JSON.stringify(v, (k, x: unknown) => (k && isSecret(k) ? "\u2026" : x));
}

/** Flags that say which of a member's own places a call was about: safe on a folded line, first that is given. */
const SCOPES = ["zone", "repo", "project", "app", "cluster", "namespace", "profile", "region", "environment", "env"];
/**
 * Whether a name may stand on a folded line, as the node decides it (`is_sayable`): short, and no address, phone number,
 * id, hash, ARN, key or path. A doubt is a no: the drawer says it.
 */
export function isSayable(name: string): boolean {
  const digits = (name.match(/\d/g) ?? []).length;
  if (!name.trim() || [...name].length > 40 || /@|\d{5,}|^arn:|[\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/iu.test(name)) return false;
  if ((digits >= 7 && !/\p{L}/u.test(name)) || (digits > 0 && /^[0-9a-f]{7,}$/i.test(name))) return false;
  return !name.split(/\s+/).some((w) => OPAQUE.test(w) || /^[a-z]{2,4}_[a-z\d]{20,}$/i.test(w) || /^(?:sk|pk|rk|xox[a-z]|xapp|gl[a-z]+t|gh[a-z])[-_](?=.*\d)/i.test(w) || /^(?:[/~]|\.{1,2}\/)|\\/.test(w) || (/^(?=.*[A-Z])[A-Z\d]{12,}$/.test(w) && (w.match(/\d+/g) ?? []).length > 1));
}

/** Where a call ran, for its folded line: a repository by its own name. Never a person's number or address, nor an id. */
export function scopeOf(c: CliCall): string {
  for (const k of SCOPES) {
    const v = flagOf(c, k);
    const name = k === "repo" ? (v.replace(/\/+$/, "").split("/").pop() ?? "") : v;
    if (isSayable(name)) return name;
  }
  return "";
}

const LISTS = /^(?:list|ls|get|describe|search|find|show)$/;
const many = (w: string | undefined): string => (w && /[^s]s$/.test(w) ? w : "");
/** What a list is of, as one of it, in the command's own word (`dns records list`, `describe-instances`, `list_issues`): `row` where it says none. */
export function unitOf(words: readonly string[]): string {
  const at = words.findIndex((w) => LISTS.test(w));
  const named = () => {
    for (const w of words) {
      const of = many(/^(?:list|describe|get|search)[-_](.+)$/.exec(w)?.[1]) || /^(.+)[-_](?:list|search)$/.exec(w)?.[1];
      if (of) return of;
    }
    return "";
  };
  // What was looked for is somebody's own words, never what was found.
  const said = at < 0 ? named() : at > 0 ? words[at - 1]! : /^(?:search|find)$/.test(words[0]!) ? "" : many(words[1]);
  const noun = said.replace(/[-_]+/g, " ").toLowerCase();
  if (!/^[a-z]{3,}(?: [a-z]+)*$/.test(noun)) return "row";
  return /ies$/.test(noun) ? noun.replace(/ies$/, "y") : /(?:ss|x|ch|sh)es$/.test(noun) ? noun.slice(0, -2) : /[^s]s$/.test(noun) ? noun.slice(0, -1) : noun;
}
export const countOf = (words: readonly string[], n: number): string => counted(unitOf(words), n);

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

/** Whether an answer says it was cut short: what is left of it is read as words, and nothing of it is counted. */
export const isCut = (text: string): boolean => /\u2026\s*$|(?:characters|lines|bytes|tokens|output) (?:truncated|omitted)/i.test(text);

/** An answer out of the envelope a tool server puts it in (`{ content: [{ type: "text", text }] }`), or that list alone. */
export function unboxed(text: string): string {
  const v = jsonOf(text);
  const parts = Array.isArray(v) ? v : bag(v)?.content;
  if (!Array.isArray(parts) || !parts.length || !parts.every((p) => bag(p)?.type === "text" && typeof bag(p)!.text === "string")) return text;
  return parts.map((p) => (p as { text: string }).text).join("\n");
}

const isBags = (v: unknown): v is Bag[] => Array.isArray(v) && v.length > 0 && v.every((x) => bag(x));

const ENVELOPES = ["result", "results", "items", "data", "nodes", "rows", "output"];
/** The records an answer holds: itself, or the one list inside its envelope (`{ result: […] }`, `{ Buckets: […] }`), which may be inside another (`{ data: { items: […] } }`). */
export function listOf(v: unknown, depth = 0): Bag[] | null {
  if (isBags(v)) return v;
  const b = bag(v);
  if (!b) return null;
  for (const k of ENVELOPES) if (isBags(b[k])) return b[k];
  const inside = Object.values(b).filter((x) => x !== null && typeof x === "object");
  if (inside.length === 1 && isBags(inside[0])) return inside[0];
  if (depth < 2) for (const k of ENVELOPES) {
    const found = bag(b[k]) && listOf(b[k], depth + 1);
    if (found) return found;
  }
  return null;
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

/** A program's own table: a line of names in capitals, two spaces or more between them, each row's values under them (`kubectl get`, `docker ps`). */
export function columnRows(text: string): Bag[] | null {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const head = lines[0] ?? "";
  if (lines.length < 2 || !/^[A-Z][A-Z\d_/()%. -]*$/.test(head)) return null;
  const names = [...head.matchAll(/\S+(?: \S+)*/g)].map((m) => [m[0], m.index] as const);
  if (names.length < 2 || new Set(names.map(([n]) => n)).size !== names.length) return null;
  const rows: Bag[] = [];
  for (const l of lines.slice(1)) {
    // A value that runs over the start of the next column's says these are no columns.
    if (names.some(([, at], i) => i > 0 && l.length >= at && l[at - 1] !== " ")) return null;
    rows.push(Object.fromEntries(names.map(([n, at], i) => [n, l.slice(at, names[i + 1]?.[1]).trim()])));
  }
  return rows;
}

/** Comma separated rows under a line of names, as many values in each. Prose with commas in it is none: a space follows them. */
export function commaRows(text: string): Bag[] | null {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  let was = false;
  const end = () => {
    if (!was && /^\s/.test(cell)) return false;
    rows[rows.length - 1]!.push(cell);
    cell = "";
    was = false;
    return true;
  };
  const said = `${text.replace(/\r/g, "").trim()}\n`;
  for (let i = 0; i < said.length; i++) {
    const c = said[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (said[i + 1] === '"') cell += said[++i];
      else quoted = false;
    } else if (c === '"' && !cell && !was) quoted = was = true;
    else if (c === "," || c === "\n") {
      if (!end()) return null;
      if (c === "\n") {
        if (rows[rows.length - 1]!.length !== rows[0]!.length) return null;
        rows.push([]);
      }
    } else if (was) return null;
    else cell += c;
  }
  rows.pop();
  const [head, ...rest] = rows;
  if (quoted || !head || head.length < 2 || !rest.length || new Set(head).size !== head.length || !head.every((h) => /^[A-Za-z_][\w .#%()/-]{0,40}$/.test(h))) return null;
  return rest.map((r) => Object.fromEntries(r.map((v, i) => [head[i]!, v])));
}

/** A record a line, each its own JSON. */
function lineRecords(text: string): Bag[] | null {
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.length < 2 || !lines.every((l) => /^\s*\{.*\}\s*$/.test(l))) return null;
  const rows = lines.map((l) => bag(jsonOf(l)));
  return rows.every((r) => r !== null) ? (rows as Bag[]) : null;
}

/** Whether words were written as Markdown: a heading and something else of it, or two kinds of mark no log has together. */
export function isMarkdown(whole: string): boolean {
  // Its start says it. Every run below has an end, so no answer can hold the page on a mark it never closes.
  const text = whole.slice(0, 8_000);
  const heading = /^#{1,6} \S/m.test(text);
  const others = [/^ {0,3}[-*] \S/m, /\*\*[^*\n]{1,300}\*\*/, /\[[^\]\n]{1,300}\]\(https?:\/\/[^)\s]{1,500}\)/, /^```/m, /^\|? ?:?-{3,}:? ?\|/m].filter((r) => r.test(text)).length;
  return others >= (heading ? 1 : 2);
}

export const TIME = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/;
export const timeOf = (v: unknown): number | undefined => {
  const at = typeof v === "string" && TIME.test(v) ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? at : undefined;
};

/** A value as a cell says it; null for one with too much in it for a cell. */
function cell(v: unknown): string | null {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? say("thread.native.yes") : say("thread.native.no");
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
/** The most rows a table is made of: past it the count still says them all, and Raw has them. */
const ROWS_MOST = 1000;
/** Where a record's own page is, by the keys services give it under; an address of an API is no page. */
const PAGES = ["html_url", "htmlUrl", "web_url", "webUrl", "permalink", "url", "link"];
const pageOf = (r: Bag): string => {
  for (const k of PAGES) {
    const href = httpsHref(r[k]);
    if (href && !/^https:\/\/api\./.test(href)) return href;
  }
  return "";
};

/**
 * Records as a table a person scans: the column that names each first, then its kind, times last, six at most. An id
 * nobody reads and a value with a record inside are left to Raw; what every row says alike is said once, as a fact.
 */
export function tableOf(all: Bag[]): { section: Extract<Section, { kind: "table" }>; same: Fact[] } | null {
  const rows = all.slice(0, ROWS_MOST);
  // Its own page is where a row leads, never one more column.
  const hrefs = rows.map(pageOf);
  const linked = hrefs.some(Boolean);
  const keys = [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))].filter((k) => !isSecret(k) && !(linked && PAGES.includes(k)));
  const same: Fact[] = [];
  const cols: Array<TableCol & { rank: number; cells: string[] }> = [];
  for (const [at, key] of keys.entries()) {
    const values = rows.map((r) => r[key]);
    const flag = values.every((v) => typeof v === "boolean" || v === null || v === undefined);
    // A yes or a no is said as it is drawn, in the language it is drawn in.
    const cells = flag ? values.map((v) => (v === true ? "yes" : v === false ? "no" : "")) : values.map(cell);
    if (cells.some((c) => c === null)) continue;
    const said = cells as string[];
    const some = said.filter(Boolean);
    if (!some.length || some.every((c) => OPAQUE.test(c))) continue;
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
  return { section: { kind: "table", cols: kept.map(({ key, label, num, mono, flag, time }) => ({ key, label, num, mono, flag, time })), rows: rows.map((_, i) => kept.map((c) => c.cells[i]!)), ...(linked ? { hrefs } : {}) }, same: same.slice(0, 3) };
}

/** A name a machine gave (`AIDAEXAMPLE7QX2:release`): one long word of capitals and digits, set as the ids beside it are. */
const TOKEN = /^(?=\S*\d)(?=\S*[A-Z])[\w:./+=-]{12,}$/;

/** A single record as facts: what a person can read of it, a record inside it left to Raw. */
export function factsOf(b: Bag, most = 12): Fact[] {
  const out: Fact[] = [];
  for (const [k, v] of Object.entries(b)) {
    const c = isSecret(k) ? "" : cell(v);
    const href = c && /^https:\/\/\S+$/.test(c) ? httpsHref(c) : "";
    if (href) out.push({ k: labelOf(k), v: c!.replace(/^https:\/\/|\/$/g, ""), mono: true, href });
    else if (c) out.push({ k: labelOf(k), v: c, mono: OPAQUE.test(c) || ADDRESS.test(c) || /^\d{9,}$/.test(c) || (TOKEN.test(c) && !TIME.test(c)) });
  }
  return out.slice(0, most);
}

/**
 * What came back, as the shape it has. `cut`: it was cut to a size with no word of it, so a list is not all there.
 * `read`: words that may be Markdown are read as it (a command's own output never is).
 */
export function answerOf(text: string, columns: readonly string[] = [], { cut = false, read = false }: { cut?: boolean; read?: boolean } = {}): { sections: Section[]; same: Fact[]; count: number } {
  const said = unboxed(text).trim();
  if (!said) return { sections: [], same: [], count: 0 };
  const json = jsonOf(said);
  const whole = json !== undefined || !(cut || isCut(said));
  const rows = !whole ? null : json === undefined ? (tabRows(said, columns) ?? lineRecords(said) ?? columnRows(said) ?? commaRows(said)) : listOf(json);
  const table = rows && tableOf(rows);
  if (rows && table) return { sections: [table.section], same: table.same, count: rows.length };
  // A list of plain words is its words, a row each.
  if (Array.isArray(json) && json.length && json.every((x) => typeof x === "string" || typeof x === "number"))
    return { sections: [{ kind: "table", cols: [{ key: "#0", label: "" }], rows: json.slice(0, ROWS_MOST).map((x) => [String(x)]) }], same: [], count: 0 };
  const one = bag(json);
  const facts = one ? factsOf(bag(one.result) ?? bag(one.output) ?? one) : [];
  if (facts.length) return { sections: [{ kind: "facts", rows: facts }], same: [], count: 0 };
  if (json === undefined && read && isMarkdown(said)) return { sections: [{ kind: "words", body: said }], same: [], count: 0 };
  return { sections: [{ kind: "text", text: json === undefined ? said : JSON.stringify(json, null, 2) }], same: [], count: 0 };
}
