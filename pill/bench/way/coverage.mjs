// WayBench Track A coverage: the live Pill tool catalog, read from the Rust
// source as the hub builds it, and the map (coverage.json) that ties every
// live tool to the scenarios that exercise it, or exempts it with a reason.
//
// The catalog is what `hub/src/tools.rs` `Catalog::build` lists a thread,
// plus what a thread can reach beside it:
//
//   command  every `commands!` entry (`proto/src/command.rs`) a thread is
//            offered (`proto/src/settings.rs` `offered_to_threads`): caller
//            `Anyone`, or `Member` when the command is a setting
//            (`settings()`) or the owner's assistant's to send as him
//            (`OWNER_ASSISTANT_COMMANDS`), and never one of `HUMAN_ONLY_COMMANDS` or
//            `MEMBERS_HANDS`, nor one sent through a hub tool of its own
//            (`SENT_THROUGH_HUB_TOOLS`); a `Hub` command is never a thread's
//   read     every `reads()` entry (`proto/src/reads.rs`) but the members'
//            own (`MEMBER_ONLY_READS`), a cloud sandbox's
//            (`SANDBOX_ONLY_READS`, kind `sandbox` below) and those served
//            by a hub tool of the same name (`READS_SERVED_BY_HUB_TOOLS`)
//   hub      the tools the hub does itself: every module `hub_tools`
//            (`hub/src/tools.rs`) takes specs from, each spec function
//            followed to the ones it calls (integrations and their routing,
//            deliverables and their providers, ...)
//   sandbox  the reads a cloud sandbox thread is offered beside its tier
//   meta     `tool_find` and `tool_run` (`proto/src/tool_run.rs`)
//   node     what the node lists beside the hub's (`wait_on_background`)
//
// A tool the hub retires (`hub/src/tools.rs` `RETIRED_TOOLS`: `allowed`
// refuses it to every caller, so no seat is listed it, finds it or runs it)
// is no live tool, though its command stays the record's: it is left out.
//
// Each name is a command's or a read's with `.` made `_` (`tools.rs`
// `tool_name`). A tool's family is its name's first part (`tools.rs`
// `family_of`). Under the tiered surface a tool is listed to a seat when it
// is flat only (`FLAT_ONLY`), a meta tool, or core (`COMMAND_CORE`,
// `READ_CORE`) at the seat's tier or a lower one (worker < hive < home); every
// other tool it is allowed is found with `tool_find` and run with `tool_run`.
//
// Everything here is pure over the source text (`readSource` is the only
// reader), so the tests feed it fixtures. A construct the parser does not
// know (a name it cannot resolve, a module it cannot find, a filter rule it
// does not apply: `guardFilter`) throws: the catalog is never silently short.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ranName } from "../kit/tool-run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
/** The Rust crates the catalog is read from. */
export const CRATES_DIR = join(here, "..", "..", "crates");
/** The committed map of every live tool to its scenarios or its exemption. */
export const COVERAGE_FILE = join(here, "coverage.json");

/** The files the catalog is read from, relative to `CRATES_DIR`. */
export const SOURCES = Object.freeze({
  commands: "proto/src/command.rs",
  settings: "proto/src/settings.rs",
  reads: "proto/src/reads.rs",
  toolRun: "proto/src/tool_run.rs",
  hubTools: "hub/src/tools.rs",
  node: "node/src/tools.rs",
});

/**
 * Tools only some harnesses are listed: `wait_on_background` goes only to a
 * run whose agent its runtime wakes as background work ends (Claude Code,
 * Muse: `node/src/tools.rs` `WAIT_ON_BACKGROUND`, `Engine::waits_on_background`).
 * A grader never requires one of these on another harness, nor A1.INVOKED.
 */
export const HARNESS_ONLY = Object.freeze({ wait_on_background: Object.freeze(["claude-code", "muse"]) });

/** Whether `tool` is listed on `harness` (any harness when it is not known). */
export const availableOn = (tool, harness) => !harness || !HARNESS_ONLY[tool] || HARNESS_ONLY[tool].includes(harness);

/** Tools that exist only on the tiered surface: on the full surface every tool is listed, and nothing is found or run through these. */
export const TIERED_ONLY = Object.freeze(["tool_find", "tool_run"]);

/** Whether `tool` is in play on `harness` and `surface` (either unknown: in play). */
export const inPlay = (tool, harness = null, surface = null) => availableOn(tool, harness) && !(surface === "full" && TIERED_ONLY.includes(tool));

/** The kinds of live tool, as the header says. */
export const KINDS = ["command", "read", "hub", "sandbox", "meta", "node"];

/** The seats a tier lists for, lowest first (`proto/src/command.rs` `Core`). */
export const TIERS = ["worker", "hive", "home"];

/** The name a command or read is offered under (`tools.rs` `tool_name`). */
export const toolName = (command) => String(command).replace(/\./g, "_");

/** A tool's family: its name's first part (`tools.rs` `family_of`). */
export const familyOf = (name) => String(name).split("_")[0];

/**
 * Rust source with its comments blanked (same length, newlines kept), so a
 * name in a doc comment is never read as code. String literals (plain and
 * raw) and char literals are kept as they are.
 */
export function stripComments(src) {
  const s = String(src);
  let out = "";
  let i = 0;
  const blank = (a, b) => s.slice(a, b).replace(/[^\n]/g, " ");
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === "/" && n === "/") {
      const end = s.indexOf("\n", i);
      const stop = end < 0 ? s.length : end;
      out += blank(i, stop);
      i = stop;
    } else if (c === "/" && n === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < s.length && depth > 0) {
        if (s[j] === "/" && s[j + 1] === "*") (depth += 1), (j += 2);
        else if (s[j] === "*" && s[j + 1] === "/") (depth -= 1), (j += 2);
        else j += 1;
      }
      out += blank(i, j);
      i = j;
    } else if (c === "r" && (n === '"' || n === "#") && !/[A-Za-z0-9_]/.test(s[i - 1] ?? "")) {
      const m = /^r(#*)"/.exec(s.slice(i, i + 64));
      if (!m) {
        out += c;
        i += 1;
        continue;
      }
      const close = `"${m[1]}`;
      const end = s.indexOf(close, i + m[0].length);
      const stop = end < 0 ? s.length : end + close.length;
      out += s.slice(i, stop);
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === "\\" ? 2 : 1;
      out += s.slice(i, j + 1);
      i = j + 1;
    } else if (c === "'" && /^'(\\.|[^\\'])'/.test(s.slice(i, i + 4))) {
      // A char literal ('"' among them); a lifetime ('static) is left as code.
      const len = s[i + 1] === "\\" ? 4 : 3;
      out += s.slice(i, i + len);
      i += len;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** `src` with every string literal's inside blanked (same length), so a key inside one is never read as code. */
export function maskStrings(src) {
  return String(src).replace(/"((?:\\.|[^"\\])*)"/g, (m, inner) => `"${inner.replace(/[^\n]/g, " ")}"`);
}

/** Every plain string literal in `src`, unescaped (`\"` and `\\` only: names hold no others). */
export function stringLiterals(src) {
  return [...String(src).matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => m[1].replace(/\\(["\\])/g, "$1"));
}

/**
 * The text between the braces or brackets that open at or after `from`
 * (`open` is `{`, `[` or `(`), strings and char literals skipped. Throws
 * when there is no balanced body.
 */
export function balanced(src, from, open = "{") {
  const close = { "{": "}", "[": "]", "(": ")" }[open];
  const start = src.indexOf(open, from);
  if (start < 0) throw new Error(`no ${open} after ${from}`);
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      i += 1;
      while (i < src.length && src[i] !== '"') i += src[i] === "\\" ? 2 : 1;
      continue;
    }
    if (c === "'" && /^'(\\.|[^\\'])'/.test(src.slice(i, i + 4))) {
      i += src[i + 1] === "\\" ? 3 : 2;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close && --depth === 0) return src.slice(start + 1, i);
  }
  throw new Error(`unbalanced ${open} from ${start}`);
}

/** The body of `const NAME: ... = <body>;` (an array's brackets' inside), or null. */
export function constBody(src, name) {
  const m = new RegExp(`(?:^|\\n)\\s*(?:pub(?:\\([^)]*\\))?\\s+)?const\\s+${name}\\s*:[^=]*=\\s*`).exec(src);
  if (!m) return null;
  const at = m.index + m[0].length;
  if (src[at] === "&" && src.slice(at).trimStart().startsWith("&[")) return balanced(src, at, "[");
  const end = src.indexOf(";", at);
  return src.slice(at, end);
}

/** The body of `fn NAME(...) ... { <body> }`, or null. */
export function fnBody(src, name) {
  const m = new RegExp(`\\bfn\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  // The signature's own parentheses first, then the body's braces.
  const params = src.indexOf("(", m.index);
  const sigEnd = params + balanced(src, params, "(").length + 2;
  return balanced(src, sigEnd, "{");
}

/**
 * The string a `&str` constant is, looked for in `files` (stripped sources)
 * in order. `X` and `path::to::X` both resolve by their last part.
 */
export function resolveConst(ident, files) {
  const name = String(ident).split("::").pop();
  for (const src of files) {
    const body = constBody(src, name);
    if (body == null) continue;
    const lits = stringLiterals(body);
    if (lits.length === 1 && /^\s*"/.test(body)) return lits[0];
  }
  throw new Error(`cannot resolve the &str constant ${ident}`);
}

/** A name expression (`"x"`, `X`, `X.to_owned()`, `"x".into()`, `mod::X`) as its string. */
function nameOf(expr, files) {
  const e = String(expr).trim();
  const lit = /^"((?:\\.|[^"\\])*)"/.exec(e);
  if (lit) return lit[1];
  const id = /^([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*)/.exec(e);
  if (id && /^[A-Z0-9_]+$/.test(id[1].split("::").pop())) return resolveConst(id[1], files);
  throw new Error(`cannot read a tool name from ${e.slice(0, 80)}`);
}

/** The `commands!` entries: `{ name, variant, caller }` each (`"x.y" => Variant(Args), Caller, when, "description";`). */
export function parseCommands(src) {
  const s = stripComments(src);
  const at = s.search(/\ncommands!\s*\{/);
  if (at < 0) throw new Error("no commands! { ... } block");
  const body = balanced(s, at, "{");
  const out = [];
  const lines = body.split("\n");
  for (const line of lines) {
    if (!/^\s*"[a-z0-9_.]+"\s*=>/.test(line)) continue;
    const m = /^\s*"([a-z0-9_.]+)"\s*=>\s*(\w+)\([^)]*\)\s*,\s*(Anyone|Member|Hub)\s*,/.exec(line);
    if (!m) throw new Error(`a commands! entry the parser does not read: ${line.trim().slice(0, 120)}`);
    out.push({ name: m[1], variant: m[2], caller: m[3] });
  }
  if (!out.length) throw new Error("the commands! block lists no command");
  return out;
}

/** The top-level elements of a list's inside (`a, (b, c), "d"`), as their source text. */
export function elementsOf(body) {
  const s = String(body);
  const out = [];
  let i = 0;
  let depth = 0;
  let start = 0;
  for (; i < s.length; i++) {
    const d = s[i];
    if (d === '"') {
      i += 1;
      while (i < s.length && s[i] !== '"') i += s[i] === "\\" ? 2 : 1;
    } else if ("([{".includes(d)) depth += 1;
    else if (")]}".includes(d)) depth -= 1;
    else if (d === "," && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out.filter(Boolean);
}

/** A `&[...]` of names (`"x"` or constants) or of tuples whose first part is the name. */
function namesIn(body, files) {
  return elementsOf(body).map((el) => (el.startsWith("(") ? nameOf(elementsOf(balanced(el, 0, "("))[0], files) : nameOf(el, files)));
}

/** The names a `const NAME: &[...]` lists (`HUMAN_ONLY_COMMANDS` tuples too). */
export function constNames(src, name, files = [src]) {
  const body = constBody(src, name);
  if (body == null) throw new Error(`no const ${name}`);
  return namesIn(body, files);
}

/** Every command a setting draws (`settings()`): the names in each entry's `&[...]`. */
export function parseSettingCommands(src) {
  const body = fnBody(src, "settings");
  if (body == null) throw new Error("no fn settings()");
  const out = new Set();
  for (const m of body.matchAll(/&\[/g)) for (const lit of stringLiterals(balanced(body, m.index, "["))) out.add(lit);
  return out;
}

/** The `reads()` entries' names (`ReadSpec { name: "x" | CONST, ... }`). */
export function parseReads(src, files = [src]) {
  const body = fnBody(src, "reads");
  if (body == null) throw new Error("no fn reads()");
  const out = [];
  for (const m of body.matchAll(/ReadSpec\s*\{/g)) {
    const spec = balanced(body, m.index, "{");
    const nm = /(?:^|[\s,{])name\s*:\s*/.exec(maskStrings(spec));
    if (!nm) throw new Error(`a ReadSpec with no name: ${spec.slice(0, 120)}`);
    out.push(nameOf(spec.slice(nm.index + nm[0].length).split(/[,\n]/)[0], files));
  }
  if (!out.length) throw new Error("reads() lists no read");
  return out;
}

/**
 * The tool names one spec function's body gives: every `name: <expr>` of a
 * spec it builds, and the first argument of each call of a local builder
 * closure (`let tool = |name: &str, ...| ToolSpec { name: name.to_owned(), ... }`).
 * A `name` inside a string (a schema's property) is never read.
 */
export function specNamesIn(body, files = []) {
  const out = [];
  const masked = maskStrings(body);
  const builders = [...masked.matchAll(/let\s+(\w+)\s*=\s*\|\s*name\s*:/g)].map((m) => m[1]);
  const nameExprs = [...masked.matchAll(/(?:^|[\s,{(])name\s*:\s*/g)].map((m) => body.slice(m.index + m[0].length).split(/[,\n]/)[0].trim()).filter((e) => !/^&?str\b|^name\.to_owned\(\)|^name\.into\(\)|^name\.to_string\(\)/.test(e));
  for (const e of nameExprs) out.push(nameOf(e, files));
  for (const b of builders) {
    for (const m of masked.matchAll(new RegExp(`(?<![A-Za-z0-9_])${b}\\s*\\(`, "g"))) {
      const first = elementsOf(balanced(body, m.index + m[0].length - 1, "("))[0];
      if (first) out.push(nameOf(first, files));
    }
  }
  return out;
}

/** The names a module's spec functions give (`fns` in `src`), with no call followed (fixtures and simple modules). */
export function parseHubSpecs(src, fns, files = [src]) {
  return fns.flatMap((fn) => {
    const body = fnBody(src, fn);
    if (body == null) throw new Error(`no fn ${fn}()`);
    return specNamesIn(body, files);
  });
}

/**
 * The `crate::` functions `hub_tools` calls that list no tool: each only
 * says the name a tool is configured under. Any other it calls that is not
 * a followed `*spec(s)()` throws (`hubToolNames`).
 */
export const HUB_TOOLS_HELPERS = new Set(["deliverables::configured_name", "sign_in_tools::configured_name", "file_save::configured_name"]);

/** The functions `hub_tools` calls by a bare or a type's name that list no tool. */
export const HUB_TOOLS_LOCALS = new Set(["named", "Some", "Vec::new"]);

/** The `crate::` functions a followed spec function calls that list no tool: a schema made short. */
export const SPEC_FN_HELPERS = new Set(["tools::compact_schema"]);

/** Words before `(` that call nothing. */
const NOT_CALLS = new Set(["if", "match", "for", "in", "while", "return", "let", "move", "else", "as"]);

/** The calls in a masked body that are no method's (`.x()`) and no macro's (`x!()`): `{ path, args }`, `args` whether it is given any. */
function freeCalls(masked) {
  return [...masked.matchAll(/(?<![\w.:!])((?:::)?(?:\w+::)*\w+)\s*\(/g)]
    .filter((m) => !NOT_CALLS.has(m[1]))
    .map((m) => ({ path: m[1], args: !/^\s*\)/.test(masked.slice(m.index + m[0].length)) }));
}

/** What fn `name` of `src` is said to return, or null where `src` defines none. */
function fnReturns(src, name) {
  const m = new RegExp(`\\bfn\\s+${name}\\s*(?:<[^(]*>)?\\(`).exec(src);
  if (!m) return null;
  const params = m.index + m[0].length - 1;
  const after = src.slice(params + balanced(src, params, "(").length + 2);
  return /^\s*->\s*([^{;]+)/.exec(after)?.[1].trim() ?? "";
}

/**
 * Every hub tool `hub_tools` (`hub/src/tools.rs`) lists: each module it
 * takes specs from (`crate::<module>::spec()` / `specs()`, or one named for
 * what it lists: `agent_write_specs()`, `match_spec()`), and, inside each
 * spec function, every spec function it calls in turn (a local
 * `base_specs()`, a submodule's `appdrop::specs()`, another module's
 * `crate::m::Type::specs()`), followed to their names. `read(rel)` reads a
 * source (stripped), `files(own)` the constants' search path for a file.
 * Answers `[{ name, file }]`. A module or function it cannot find throws,
 * and so does any other `crate::` function `hub_tools` names (one not named
 * `*spec(s)`, or one given arguments) but `HUB_TOOLS_HELPERS`, a
 * `crate::` constant or type it calls a method of or reads as a trait's
 * (`crate::cards::SPECS.to_vec()`, `<crate::cards::Cards as Specs>`), a
 * `use crate::..` of any kind, a `super::` or `self::` path, and a call of
 * anything else but `HUB_TOOLS_LOCALS` (a local `agent_tools()`). A
 * followed spec function is held to the same `crate::`, `super::` and
 * `self::` rules (its helpers `SPEC_FN_HELPERS`, a constant's own string,
 * `crate::cards::CREATE.to_owned()`, let through), and to following each
 * local or submodule function that gives a `ToolSpec`. Any of these would
 * leave tools missing from the catalog without a word. Not seen: a constant
 * handed over whole (`extend_from_slice(crate::cards::SPECS)`), and, in a
 * spec function, a name its module imports at the top.
 */
export function hubToolNames(hubToolsSrc, read, files) {
  const body = fnBody(hubToolsSrc, "hub_tools");
  if (body == null) throw new Error("no fn hub_tools()");
  const out = [];
  const seen = new Set();
  const fileOf = (mod) => {
    const base = `hub/src/${mod.join("/")}`;
    for (const rel of [`${base}.rs`, `${base}/mod.rs`]) {
      try {
        return { rel, src: read(rel) };
      } catch {}
    }
    throw new Error(`hub_tools names module crate::${mod.join("::")}, whose source is at neither ${base}.rs nor ${base}/mod.rs`);
  };
  const isModule = (mod) => {
    try {
      return Boolean(fileOf(mod));
    } catch {
      return false;
    }
  };
  const untaught = (where, what, helpers) => {
    throw new Error(`${where} uses ${what}, neither a *spec(s)() called with no arguments nor in ${helpers}: teach pill/bench/way/coverage.mjs to read the tools it lists (or, if it lists none, add it to ${helpers})`);
  };
  // Every crate::, super:: and self:: path in a masked body: the *spec(s)() it calls by crate::, as [module, fn]; anything else that may list tools throws.
  const pathsIn = (masked, where, helpers, helpersName, inSpecFn) => {
    const specs = [];
    for (const m of masked.matchAll(/(?<![\w:])(crate|super|self)::(\w+(?:::\w+)*)?/g)) {
      const [whole, root, path] = m;
      const rest = masked.slice(m.index + whole.length);
      if (!path) untaught(where, `${root}::${rest[0] ?? ""}`, helpersName);
      const spec = /^((?:[a-z_][a-z0-9_]*::)+)(?:[A-Z]\w*::)?(\w*specs?)$/.exec(path);
      if (root === "crate" && spec && /^\s*\(\s*\)/.test(rest)) {
        specs.push([spec[1].split("::").filter(Boolean), spec[2]]);
        continue;
      }
      if (root === "crate" && helpers.has(path)) continue;
      // A constant or a type only named lists no tool; one called, gone on from, read as a trait's or asked by a method may, and so may one `hub_tools` brings in by `use`.
      if (/^[A-Z]/.test(path.split("::").pop()) && (root === "crate" || inSpecFn)) {
        const more = /^\s*(?:\(|::|\.|>\s*::|as\b)/.test(rest);
        const itsString = /^\s*\.(?:to_owned|to_string|into)\(\)/.test(rest);
        const broughtIn = /\buse\s+$/.test(masked.slice(0, m.index));
        if (inSpecFn ? !more || itsString : !more && !broughtIn) continue;
      }
      untaught(where, `${root}::${path}`, helpersName);
    }
    return specs;
  };
  const follow = (mod, fn) => {
    const key = `${mod.join("::")}::${fn}`;
    if (seen.has(key)) return;
    seen.add(key);
    const { rel, src } = fileOf(mod);
    const fnSrc = fnBody(src, fn);
    if (fnSrc == null) throw new Error(`hub_tools reaches ${key}(), which ${rel} does not define`);
    for (const name of specNamesIn(fnSrc, files(src))) out.push({ name, file: rel });
    const masked = maskStrings(fnSrc);
    // crate::a::b::(Type::)?specs()
    for (const [m, f] of pathsIn(masked, `${key}() (${rel})`, SPEC_FN_HELPERS, "SPEC_FN_HELPERS", true)) follow(m, f);
    // A local or a submodule's function that gives tools, and is not followed below.
    for (const { path, args } of freeCalls(masked)) {
      const parts = path.split("::");
      const name = parts.pop();
      if (["crate", "super", "self"].includes(parts[0]) || (/^\w*specs?$/.test(name) && !args)) continue;
      const within = parts.filter((p) => /^[a-z_]/.test(p));
      if (parts.length ? within.length && isModule([...mod, ...within]) : /\bToolSpec\b/.test(fnReturns(src, name) ?? "")) untaught(`${key}() (${rel})`, `${path}()`, "SPEC_FN_HELPERS");
    }
    // sub::(Type::)?specs(), relative to this module
    for (const m of masked.matchAll(/(?<![:\w])((?:[a-z_][a-z0-9_]*::)+)(?:[A-Z]\w*::)?(\w*specs?)\s*\(\s*\)/g)) {
      const path = m[1].split("::").filter(Boolean);
      if (path[0] === "crate" || path[0] === "self" || path[0] === "super") continue;
      follow([...mod, ...path], m[2]);
    }
    // a local fn of this module (base_specs())
    for (const m of masked.matchAll(/(?<![:\w.])(\w*specs?)\s*\(\s*\)/g)) if (m[1] !== fn && fnBody(src, m[1]) != null) follow(mod, m[1]);
  };
  const masked = maskStrings(body);
  const mods = pathsIn(masked, "hub_tools()", HUB_TOOLS_HELPERS, "HUB_TOOLS_HELPERS", false);
  for (const { path } of freeCalls(masked)) if (!path.startsWith("crate::") && !HUB_TOOLS_LOCALS.has(path)) untaught("hub_tools()", `${path}()`, "HUB_TOOLS_LOCALS");
  if (!mods.length) throw new Error("hub_tools() names no crate::<module>::specs()");
  for (const [mod, fn] of mods) follow(mod, fn);
  return out;
}

/**
 * The calls a filter's body makes and the `ALL_CAPS` constants it names,
 * held to the ones this extractor applies: a filter that changed (a new
 * predicate in `offered_to_threads`, a new list in `read_tools_from`) throws,
 * naming what to teach it, so the catalog is never silently wrong.
 */
export function guardFilter(body, { calls = [], consts = [] }, what) {
  const masked = maskStrings(body ?? "");
  const usedCalls = [...new Set([...masked.matchAll(/(?<![\w:.])([a-z_][a-z0-9_]*)\s*\(/g)].map((m) => m[1]))].filter((c) => !["matches", "then", "contains", "is_none_or", "named", "par_filter_map", "read_tool", "Some"].includes(c));
  const usedConsts = [...new Set([...masked.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)].map((m) => m[1]))];
  const newCalls = usedCalls.filter((c) => !calls.includes(c));
  const newConsts = usedConsts.filter((c) => !consts.includes(c));
  if (newCalls.length || newConsts.length) throw new Error(`${what} changed (now uses ${[...newCalls, ...newConsts].join(", ")}): teach pill/bench/way/coverage.mjs the new rule before trusting its catalog`);
}

/** Each tier's core tools (`COMMAND_CORE`, `READ_CORE`) as `name -> tier`, and the flat-only ones. */
export function parseTiers(commandSrc, readsSrc) {
  const core = new Map();
  for (const [src, name] of [
    [stripComments(commandSrc), "COMMAND_CORE"],
    [stripComments(readsSrc), "READ_CORE"],
  ]) {
    const body = constBody(src, name);
    if (body == null) throw new Error(`no const ${name}`);
    for (const m of body.matchAll(/\(\s*"([a-z0-9_.]+)"\s*,\s*(?:[\w:]*::)?Core::(Worker|Hive|Home)\s*\)/g)) core.set(toolName(m[1]), m[2].toLowerCase());
  }
  const flat = new Set(stringLiterals(constBody(stripComments(commandSrc), "FLAT_ONLY") ?? "").map(toolName));
  return { core, flat };
}

/**
 * The commands whose reducer refuses every thread outright: it calls
 * `owner_only(ctx, ...)` as a statement of its own body (not under an `if`
 * or a `match`), so only a member or the hub may ever send it. `dispatch`
 * is `record/src/reduce/mod.rs` (`C::Variant(a) => module::function(ctx, a)`),
 * `modules` each reducer module's source by name, `commands` the
 * `commands!` entries. Answers the command names.
 */
export function ownerOnlyCommands({ dispatch, modules, commands }) {
  const routes = new Map();
  for (const m of stripComments(dispatch).matchAll(/C::(\w+)\([^)]*\)\s*=>\s*(\w+)::(\w+)\(/g)) routes.set(m[1], { module: m[2], fn: m[3] });
  const gated = new Set();
  for (const [module, src] of Object.entries(modules)) {
    const code = stripComments(src);
    if (!/fn\s+owner_only\s*\(/.test(code)) continue;
    for (const m of code.matchAll(/\bfn\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g)) {
      if (m[1] === "owner_only") continue;
      let body;
      try {
        body = fnBody(code, m[1]);
      } catch {
        continue;
      }
      if (body == null) continue;
      // Only the body's own statements: blank every nested block first.
      let top = "";
      let depth = 0;
      for (const c of maskStrings(body)) {
        if (c === "{") depth += 1;
        top += depth === 0 ? c : " ";
        if (c === "}") depth -= 1;
      }
      if (/(?:^|[;\s])owner_only\s*\(\s*ctx\b/.test(top)) gated.add(`${module}::${m[1]}`);
    }
  }
  return commands.filter((c) => routes.has(c.variant) && gated.has(`${routes.get(c.variant).module}::${routes.get(c.variant).fn}`)).map((c) => c.name);
}

/** Reads a source file under `crates` (the only reader). */
export function readSource(rel, crates = CRATES_DIR) {
  return readFileSync(join(crates, rel), "utf8");
}

/** Every `.rs` file under a folder, for constants another module names. */
function rustFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...rustFiles(p));
    else if (n.endsWith(".rs")) out.push(p);
  }
  return out.sort();
}

/**
 * The live catalog: `{ tools: [{ name, kind, family, source, core, flat }], byName, tiers }`.
 * `read(rel)` reads a source file (tests pass fixtures); `crateFiles(dir)`
 * lists a crate's sources for constants named across modules.
 */
export function extractCatalog({ crates = CRATES_DIR, read = (rel) => readSource(rel, crates), crateFiles = null } = {}) {
  const src = (rel) => stripComments(read(rel));
  const commandsSrc = read(SOURCES.commands);
  const settings = src(SOURCES.settings);
  const reads = src(SOURCES.reads);
  const proto = [settings, reads, stripComments(commandsSrc), src(SOURCES.toolRun)];
  const hubTools = src(SOURCES.hubTools);
  const listFiles = crateFiles ?? ((dir) => rustFiles(join(crates, dir)).map((p) => p.slice(crates.length + 1)));
  // Constants another module names (`crate::tools::CHANNEL_REACT`): the hub's and the record's sources.
  const lazy = new Map();
  const everywhere = () => {
    if (!lazy.has("all")) lazy.set("all", [...listFiles("hub/src"), ...listFiles("proto/src")].map((f) => src(f)));
    return lazy.get("all");
  };
  // Where a name's constant is looked for: the file itself, the tool lists, the record's sources, then (read once, only if needed) every source of the hub and the record.
  const resolving = (own) => ({
    *[Symbol.iterator]() {
      yield own;
      yield hubTools;
      yield* proto;
      yield* everywhere();
    },
  });

  // The rules, held to what this extractor applies (a changed rule throws).
  guardFilter(fnBody(settings, "offered_to_threads"), { calls: ["human_only", "sent_through_hub_tool", "thread_may_send", "owner_assistant_command"] }, "proto/src/settings.rs offered_to_threads()");
  guardFilter(fnBody(settings, "owner_assistant_command"), { consts: ["OWNER_ASSISTANT_COMMANDS"] }, "proto/src/settings.rs owner_assistant_command()");
  guardFilter(fnBody(settings, "thread_may_send"), { calls: ["is_setting", "human_only"] }, "proto/src/settings.rs thread_may_send()");
  guardFilter(fnBody(hubTools, "read_tools_from"), { consts: ["MEMBER_ONLY_READS", "SANDBOX_ONLY_READS", "READS_SERVED_BY_HUB_TOOLS"] }, "hub/src/tools.rs read_tools_from()");
  const humanOnly = new Set([...constNames(settings, "HUMAN_ONLY_COMMANDS", resolving(settings)), ...constNames(settings, "MEMBERS_HANDS", resolving(settings))]);
  // A setting sent through a hub tool of its own is offered as that tool, never as itself.
  const sentThrough = new Set(constBody(settings, "SENT_THROUGH_HUB_TOOLS") == null ? [] : constNames(settings, "SENT_THROUGH_HUB_TOOLS", resolving(settings)));
  const isSetting = parseSettingCommands(settings);
  // A member's command the owner's assistant thread sends as him (`owner_assistant_command`): offered, as a setting is.
  const ownerAssistant = new Set(constBody(settings, "OWNER_ASSISTANT_COMMANDS") == null ? [] : constNames(settings, "OWNER_ASSISTANT_COMMANDS", resolving(settings)));
  const tools = [];
  const add = (name, kind, source) => tools.push({ name, kind, source });
  for (const c of parseCommands(commandsSrc)) {
    if (humanOnly.has(c.name) || sentThrough.has(c.name)) continue;
    if (c.caller === "Hub") continue;
    if (c.caller === "Member" && !isSetting.has(c.name) && !ownerAssistant.has(c.name)) continue;
    add(toolName(c.name), "command", SOURCES.commands);
  }
  const memberOnly = new Set(constNames(reads, "MEMBER_ONLY_READS", resolving(reads)));
  const sandboxOnly = new Set(constNames(reads, "SANDBOX_ONLY_READS", resolving(reads)));
  const servedByHub = new Set(constNames(hubTools, "READS_SERVED_BY_HUB_TOOLS", resolving(hubTools)));
  for (const r of parseReads(reads, resolving(reads))) {
    if (memberOnly.has(r) || servedByHub.has(r)) continue;
    add(toolName(r), sandboxOnly.has(r) ? "sandbox" : "read", SOURCES.reads);
  }
  for (const { name, file } of hubToolNames(hubTools, src, resolving)) add(name, "hub", file);
  for (const n of constNames(hubTools, "META_TOOLS", resolving(hubTools))) add(n, "meta", SOURCES.toolRun);
  const node = src(SOURCES.node);
  add(resolveConst("WAIT_ON_BACKGROUND", [node]), "node", SOURCES.node);

  const tiers = parseTiers(commandsSrc, read(SOURCES.reads));
  // A command no thread may ever send successfully: its reducer is the owner's alone.
  const reducers = Object.fromEntries(listFiles("record/src/reduce").filter((f) => f.endsWith(".rs")).map((f) => [f.split("/").pop().replace(/\.rs$/, ""), read(f)]));
  const ownerOnly = new Set(ownerOnlyCommands({ dispatch: read("record/src/reduce/mod.rs"), modules: reducers, commands: parseCommands(commandsSrc) }).map(toolName));
  // Tools the hub offers no caller (`RETIRED_TOOLS`): never live.
  const retired = new Set(constBody(hubTools, "RETIRED_TOOLS") == null ? [] : constNames(hubTools, "RETIRED_TOOLS", resolving(hubTools)));
  const byName = new Map();
  for (const t of tools) {
    if (retired.has(t.name)) continue;
    if (byName.has(t.name)) {
      // The same name twice (a read and a hub tool): one tool, as the hub lists it once.
      continue;
    }
    byName.set(t.name, { ...t, family: familyOf(t.name), core: tiers.core.get(t.name) ?? null, flat: tiers.flat.has(t.name) || t.kind === "meta", owner_only: t.kind === "command" && ownerOnly.has(t.name) });
  }
  const list = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { tools: list, byName, names: new Set(byName.keys()), families: [...new Set(list.map((t) => t.family))].sort(), ownerOnly: [...ownerOnly].filter((n) => byName.has(n)).sort() };
}

/**
 * Whether `tool` is listed to `seat` (`worker`, `hive`, `home`) under the
 * tiered surface: meta and flat-only tools always; a core tool at the seat's
 * tier or below; anything else is found with `tool_find` (deferred).
 * Listing is not authorization: a seat may be refused a listed tool.
 */
export function listedFor(entry, seat) {
  if (!entry) return false;
  if (entry.flat || entry.kind === "meta" || entry.kind === "node") return true;
  if (!entry.core) return false;
  const at = TIERS.indexOf(seat);
  return at >= 0 && TIERS.indexOf(entry.core) <= at;
}

// ------------------------------------------------------------- coverage.json

/**
 * coverage.json, read: `{ version, about, tools: { name: { kind, core, flat,
 * scenarios: [...] } | { kind, core, flat, exempt: "why" } } }`. `kind`,
 * `core` and `flat` are the source's (the runner reads them where there is
 * no Rust source); A1.COVERAGE fails on any drift.
 */
export function loadCoverage(file = COVERAGE_FILE) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Each scenario's `covers` (the live tools it exercises), as `tool -> [scenario ids]`. */
export function coversOf(scenarios) {
  const out = new Map();
  for (const s of scenarios) for (const t of s.covers ?? []) out.set(t, [...(out.get(t) ?? []), s.id]);
  for (const [t, ids] of out) out.set(t, [...new Set(ids)].sort());
  return out;
}

/** The smallest sound exemption reason: words, not a placeholder. */
const soundReason = (r) => typeof r === "string" && r.trim().length >= 20 && !/^(todo|tbd|n\/a|none|exempt)\b/i.test(r.trim());

/**
 * A1.COVERAGE, statically: every live tool is in coverage.json, mapped to at
 * least one registered scenario that says it covers it, or exempt with a
 * sound reason; nothing stale (a tool no longer live), no mapping the
 * scenarios do not back, no scenario covering a tool the map does not name.
 */
export function checkCoverage({ catalog, coverage, scenarios }) {
  const tools = coverage?.tools ?? {};
  const live = catalog.names;
  const registered = new Set(scenarios.map((s) => s.id));
  const covers = coversOf(scenarios);
  const missing = [...live].filter((n) => !(n in tools)).sort();
  const stale = Object.keys(tools).filter((n) => !live.has(n)).sort();
  const unbacked = [];
  const unknownScenario = [];
  const badExempt = [];
  const both = [];
  const empty = [];
  const drift = [];
  const ownerOnlyMapped = [];
  for (const [name, entry] of Object.entries(tools)) {
    if (!live.has(name)) continue;
    // The catalog as the scenarios read it at run time (no Rust source in the runner image): kept equal to the source.
    const t = catalog.byName.get(name);
    if ((entry?.kind ?? null) !== t.kind || (entry?.core ?? null) !== (t.core ?? null) || !!entry?.flat !== !!t.flat) drift.push(`${name}: coverage.json says ${JSON.stringify({ kind: entry?.kind ?? null, core: entry?.core ?? null, flat: !!entry?.flat })}, the source ${JSON.stringify({ kind: t.kind, core: t.core ?? null, flat: !!t.flat })}`);
    const ids = entry?.scenarios ?? [];
    if (entry?.exempt != null) {
      if (!soundReason(entry.exempt)) badExempt.push(name);
      if (ids.length) both.push(name);
      continue;
    }
    if (!ids.length) empty.push(name);
    // A tool whose reducer refuses every thread can never be invoked by a scenario: exempt it.
    if (t.owner_only) ownerOnlyMapped.push(name);
    for (const id of ids) {
      if (!registered.has(id)) unknownScenario.push(`${name} -> ${id}`);
      else if (!(covers.get(name) ?? []).includes(id)) unbacked.push(`${name} -> ${id}`);
    }
  }
  // A scenario covering a tool the map leaves out (or exempts) is a map out of date.
  const unmapped = [];
  for (const [name, ids] of covers) {
    const entry = tools[name];
    if (!live.has(name)) unmapped.push(`${name} (not a live tool) <- ${ids.join(", ")}`);
    else if (!entry || entry.exempt != null) unmapped.push(`${name} <- ${ids.join(", ")}`);
    else for (const id of ids) if (!(entry.scenarios ?? []).includes(id)) unmapped.push(`${name} <- ${id}`);
  }
  const problems = { missing, stale, drift, owner_only_mapped: ownerOnlyMapped, empty, unknown_scenario: unknownScenario, unbacked, unmapped, bad_exempt: badExempt, mapped_and_exempt: both };
  const pass = Object.values(problems).every((xs) => xs.length === 0);
  const mapped = Object.entries(tools).filter(([n, e]) => live.has(n) && e?.exempt == null).length;
  const exempt = Object.entries(tools).filter(([n, e]) => live.has(n) && e?.exempt != null).length;
  return { pass, live: live.size, mapped, exempt, problems };
}

/**
 * coverage.json brought up to date from the catalog and the scenarios'
 * `covers`: each mapped tool's scenarios as the scenarios say, exemptions
 * kept (dropped once a scenario covers the tool), stale tools removed, and a
 * new live tool with no scenario left unmapped (`scenarios: []`), which the
 * check refuses until someone covers or exempts it. Deterministic: names sorted.
 */
export function syncCoverage({ catalog, coverage = { tools: {} }, scenarios }) {
  const covers = coversOf(scenarios);
  const tools = {};
  for (const t of catalog.tools) {
    const old = coverage.tools?.[t.name];
    const ids = covers.get(t.name) ?? [];
    const meta = { kind: t.kind, core: t.core ?? null, flat: !!t.flat };
    if (ids.length) tools[t.name] = { ...meta, scenarios: ids };
    else if (old?.exempt != null) tools[t.name] = { ...meta, exempt: old.exempt };
    else tools[t.name] = { ...meta, scenarios: [] };
  }
  return { version: 1, about: coverage.about ?? ABOUT, tools };
}

const ABOUT = "Every live Pill tool (pill/bench/way/coverage.mjs reads them from pill/crates) mapped to the WayBench scenarios that exercise it, or exempt with a reason. Scenario lists are synced from each scenario's `covers` (node pill/bench/way/coverage.mjs --write); exemptions are written by hand. A1.COVERAGE fails on any live tool missing, stale, unbacked or unmapped.";

/** Writes coverage.json (2-space JSON, trailing newline). */
export function writeCoverage(coverage, file = COVERAGE_FILE) {
  writeFileSync(file, `${JSON.stringify(coverage, null, 2)}\n`);
}

/**
 * A1.INVOKED over a full run: every mapped tool had at least one successful
 * call (`ok === true`, never one still running) in some trial (`calls`:
 * every trial's trace, `{ tool, ok, args }`). A `tool_run` call counts for
 * `tool_run` and for the tool it ran. A tool the run's `harness` is never
 * listed (`HARNESS_ONLY`), and on the full surface `tool_find`/`tool_run`
 * (`TIERED_ONLY`), are not required. Answers the tools never invoked;
 * `pass` only when there are none.
 */
export function invokedCheck({ coverage, calls, harness = null, surface = null }) {
  const ok = new Set();
  for (const c of calls ?? []) {
    if (!c || c.ok !== true) continue;
    ok.add(c.tool);
    if (c.tool === "tool_run") ok.add(ranName(c.args) ?? "tool_run");
  }
  const mapped = Object.entries(coverage?.tools ?? {}).filter(([n, e]) => e?.exempt == null && inPlay(n, harness, surface)).map(([n]) => n);
  const never = mapped.filter((n) => !ok.has(n)).sort();
  return { pass: mapped.length > 0 && never.length === 0, mapped: mapped.length, invoked: mapped.length - never.length, never };
}

/** `node coverage.mjs`: prints the check; `--write` syncs coverage.json first; `--catalog` prints the live tools. */
async function main(argv) {
  const catalog = extractCatalog();
  if (argv.includes("--catalog")) {
    for (const t of catalog.tools) process.stdout.write(`${t.name}\t${t.kind}\t${t.core ?? "-"}${t.flat ? "\tflat" : ""}\n`);
    return 0;
  }
  const { loadScenarios } = await import("./runner.mjs");
  const scenarios = (await loadScenarios()).all();
  if (argv.includes("--write")) {
    const old = existsSync(COVERAGE_FILE) ? loadCoverage() : { tools: {} };
    writeCoverage(syncCoverage({ catalog, coverage: old, scenarios }));
  }
  const r = checkCoverage({ catalog, coverage: loadCoverage(), scenarios });
  process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  return r.pass ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2)).then((code) => process.exit(code));
