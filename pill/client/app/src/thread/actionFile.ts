// A file an action read or wrote, opened from its line (Step 0 spec `waves/active #36612`): which lines name one file
// (`fileActionParts`: the verb and the file, split so the file is a chip of its own), the icon its kind has
// (`fileKindIcon`), where the file is from what the action was given (`fileTargetOfInput`), and the machine it is on
// (`resolveActionNode`). Pure: nothing here asks the hub, so a list of 14 lines asks nothing until one is pressed.

import { bareToolId, effectiveCategory } from "./actionLanguage";
import type { ActionCategory, ActionVisibility } from "./actionLanguage";
import { absoluteIn, extOf, nameOf } from "../files/fileLinks";

/** What a line says of an action: its words as shown, and what the node said of it. */
export interface FileActionFacts {
  kind?: string;
  text: string;
  state?: string;
  category?: ActionCategory;
  toolId?: string;
  visibility?: ActionVisibility;
}

/** A line split for its file: the verb ("Read", "Edited"), the file as the line names it, and whether it read or wrote. */
export interface FileActionParts {
  verb: string;
  file: string;
  kind: "read" | "edit";
}

/** Where an action's file is: its path as given, and the machine or place it was read on when the call named one. */
export interface ActionFileTarget {
  path: string;
  node?: string;
  place?: string;
}

/** Tools that read one file, by their bare lowercase name. */
const READ_TOOLS = new Set(["read_file", "read", "readfile", "view", "view_file", "cat", "notebook_read", "notebookread", "files_read_from_node"]);
/** Tools that write or edit one file. */
const EDIT_TOOLS = new Set([
  "write_file",
  "write",
  "writefile",
  "write_to_file",
  "edit_file",
  "edit",
  "editfile",
  "multi_edit",
  "multiedit",
  "apply_patch",
  "applypatch",
  "notebook_edit",
  "notebookedit",
  "str_replace",
  "str_replace_editor",
  "str_replace_based_edit_tool",
  "replace_file_content",
  "multi_replace_file_content",
]);
/** Tools that run a command: a line of theirs names a file only when it says it read or watched one. */
const EXEC_TOOLS = new Set(["exec", "bash", "shell", "run_command", "terminal", "command"]);
/** Tools that call another tool by name (`tool_run`): their line's words say what was done. */
const WRAPPER_TOOLS = new Set(["tool_run"]);
/** Tools that look for or list files, or show the app's own (deliverables, pages, the wiki): never a file chip. */
const NEVER_TOOLS = /^(search|grep|glob|find|ls|list_dir|list_directory|search_files|grep_search|find_by_name|codebase_search|files_find|files_grep|files_list(_on_node)?|files_recent|files_volumes|deliverable_.*|deliverables_.*|page_.*|wiki_.*|board_.*|web_.*|webfetch|websearch|fetch)$/;

/** Verbs a line opens with when it read a file, and when it wrote one. */
const READ_VERB = /^(Read|Reading|Viewed|Viewing|Opened|Opening|Watched|Watching)$/;
const EDIT_VERB = /^(Edited|Editing|Wrote|Writing|Created|Creating|Patched|Patching|Updated|Updating|Changed|Changing|Modified|Modifying)$/;
/** A command's line names a file it read only so. */
const EXEC_VERB = /^(Read|Reading|Watched|Watching)$/;

/** Words a line may end with that name no file (`Read the JSON`, `Edited a commit`). */
const GENERIC = new Set([
  "file",
  "files",
  "a file",
  "the file",
  "json",
  "the json",
  "git history",
  "the git history",
  "a commit",
  "the commit",
  "git blame",
  "deliverable",
  "a deliverable",
  "the deliverable",
  "code",
  "the code",
  "rust code",
  "dependencies",
  "the dependencies",
  "changes",
  "the changes",
  "tool output",
  "tool schema",
  "the plan",
  "a skill",
  "output",
  "the output",
  "logs",
  "the logs",
]);

/**
 * A name that looks like a file's: one word (no spaces), with an ending of letters and digits or a folder before it
 * (`blocks.ts`, `src/thread/Thread.tsx`, `~/notes/spec.md`, `/tmp/a.png`). A URL, a word alone or a number is not.
 */
const FILE_LIKE = /^(?:~|\.{1,2})?\/?(?:[\w@+~.,=-]+\/)*[\w@+~=-][\w@+~.,=-]*\.[A-Za-z0-9]{1,10}$/;

/** A bare tool name, Pill's own prefixes off, lowercase, `-` as `_`. */
// Another server's tool keeps its prefix (`mcp__fs__read_file`): no list here names it, so it never gets a chip it
// could not open (only Pill's own `files_read_from_node` is placed from an MCP call).
const toolName = (toolId: string | undefined): string =>
  bareToolId(toolId)
    .toLowerCase()
    .replace(/[-\s]/g, "_");

/**
 * The verb and the file of a line that read or wrote one file, else null: a line of the harness's own plumbing, one
 * that failed, one that names no file (`Read 4 files`, `Read git history`), or one whose tool looks for files, lists
 * them or shows the app's own (`deliverable_*`, `page_*`, a search) is never split. `text`: the line's words as shown.
 */
export function fileActionParts(item: FileActionFacts | null | undefined): FileActionParts | null {
  if (!item || (item.kind !== undefined && item.kind !== "action" && item.kind !== "call")) return null;
  if (item.visibility === "internal" || item.state === "failed") return null;
  const text = String(item.text ?? "").trim();
  const m = /^(\S+)\s+(.+)$/.exec(text);
  if (!m) return null;
  const verb = m[1]!;
  const file = m[2]!.trim().replace(/^["'`]|["'`]$/g, "");
  if (GENERIC.has(file.toLowerCase()) || !FILE_LIKE.test(file) || /^https?:/i.test(file)) return null;
  const tool = toolName(item.toolId);
  const kind: "read" | "edit" | null = READ_VERB.test(verb) ? "read" : EDIT_VERB.test(verb) ? "edit" : null;
  if (!kind) return null;
  if (tool) {
    if (NEVER_TOOLS.test(tool)) return null;
    if (READ_TOOLS.has(tool) || EDIT_TOOLS.has(tool) || WRAPPER_TOOLS.has(tool)) return { verb, file, kind };
    if (EXEC_TOOLS.has(tool)) return EXEC_VERB.test(verb) ? { verb, file, kind: "read" } : null;
    return null;
  }
  // A line from before the node named its tool: by its kind, as its words say it.
  const cat = effectiveCategory({ text, ...(item.category ? { category: item.category } : {}) });
  return cat === "read" || cat === "edit" ? { verb, file, kind } : null;
}

/** Endings by what a file is, for the icon of a line that read it. */
const IMAGE = new Set(["jpg", "jpeg", "png", "gif", "webp", "svg", "avif", "heic", "heif"]);
const AUDIO = new Set(["mp3", "m4a", "wav", "ogg", "oga", "opus", "aac", "flac", "weba"]);
const VIDEO = new Set(["mp4", "m4v", "webm", "mov"]);

/** The icon of a file's line: a picture, a recording or a film it read by what it is; anything it wrote the pen. */
export function fileKindIcon(file: string, kind: "read" | "edit"): string {
  if (kind === "edit") return "i-edit";
  const e = extOf(file);
  if (IMAGE.has(e)) return "i-image";
  if (AUDIO.has(e)) return "i-speak";
  if (VIDEO.has(e)) return "i-play";
  return "i-doc";
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const word = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The tool a `tool_run` names: its `name`, or its `tool` where that is left out, null or blank (the hub's `name_key_in`). */
const ranName = (run: Record<string, unknown>): string => word(run.name) || (run.name == null || typeof run.name === "string" ? word(run.tool) : "");

/** Keys a call names its one file by, in the order they are trusted. */
const PATH_KEYS = ["AbsolutePath", "TargetFile", "file_path", "filePath", "notebook_path", "path"];

/** The file a call's fields name, with the machine or place they name. */
function fromFields(f: Record<string, unknown>): ActionFileTarget | null {
  for (const k of PATH_KEYS) {
    const path = word(f[k]);
    if (path && !/^https?:/i.test(path)) {
      const node = word(f.node);
      const place = word(f.place);
      return { path, ...(node ? { node } : {}), ...(place ? { place } : {}) };
    }
  }
  return null;
}

/** The `apply_patch` form's lines that name a file it adds, changes, removes or moves to. */
const PATCH_HEADS = ["*** Add File:", "*** Update File:", "*** Delete File:", "*** Move to:"];

/** A unified diff's hunk header (`@@ -1,3 +1,4 @@`): how many lines of before and after its body holds (one, unsaid). */
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/**
 * The files a patch's text changes, each once in the order it names them, read as the hub reads them
 * (`crates/proto/src/agent.rs` `patch_files`, the same rules and fixtures). A patch in the `apply_patch` form names them
 * on its `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move to:` lines, and only those (a `+++` line
 * inside it is its text, a header with no file names none); one with none of those is read as a unified diff: each
 * `+++` line's file (its `b/` dropped, cut at a tab), or for a file it deletes (`+++ /dev/null`) the `---` line's before
 * it (its `a/` dropped). A hunk's body is counted by its header, so a line it removes or adds that starts `-- ` or `++ `
 * is never read as a file; a blank line in it is a context line whose space was trimmed. A body ends early, its header
 * overcounting, at any other line, at a `-` or `+` line it has no room left for, and at a `---`, `+++`, `@@ -` run of
 * lines unless that run is exactly the one removed and one added line it still owes before its next hunk and its two
 * lines name different files (neither `/dev/null`). A `---`, `+++` pair naming one file (or one side `/dev/null`) with
 * `a/` and `b/` prefixes ends a body even with no hunk header after it (a bare `@@`, or a truncated patch); one without
 * those prefixes (`--- x ` / `+++ x`) stays its text. The hub's `runner::delegation::patch_files` (`pill/crates/hub`)
 * reads a patch the same way.
 */
export function patchFiles(patch: string): string[] {
  const out: string[] = [];
  const keep = (file: string) => {
    const f = file.trim();
    if (f && f !== "/dev/null" && !out.includes(f)) out.push(f);
  };
  const lines = patch.split(/\r?\n/);
  let headed = false;
  for (const line of lines) {
    const trimmed = line.trimEnd();
    const head = PATCH_HEADS.find((h) => trimmed.startsWith(h));
    if (head) {
      headed = true;
      keep(trimmed.slice(head.length));
    }
  }
  if (headed) return out;
  // A unified diff's file name ends at a tab (a timestamp may follow).
  const name = (rest: string, prefix: string) => {
    const n = rest.split("\t")[0]!.trim();
    return n.startsWith(prefix) ? n.slice(prefix.length) : n;
  };
  let before: string | null = null;
  // The lines of before (`remOld`) and after (`remNew`) the open hunk still owes.
  let remOld = 0;
  let remNew = 0;
  // Whether the `---` line at `at` and the `+++` after it open the next file rather than end the open hunk's text.
  const nextFileHeader = (at: number): boolean => {
    const aRest = lines[at]!.slice(4);
    const bRest = lines[at + 1]!.slice(4);
    const aHead = aRest.split("\t")[0]!.trim();
    const bHead = bRest.split("\t")[0]!.trim();
    const a = name(aRest, "a/");
    const b = name(bRest, "b/");
    const NULL = "/dev/null";
    // Both name one file, or one side is the file added or deleted.
    const sameOrNull = a !== "" && b !== "" && (a !== NULL || b !== NULL) && (a === b || a === NULL || b === NULL);
    const abPrefixed = (aHead.startsWith("a/") || a === NULL) && (bHead.startsWith("b/") || b === NULL);
    const hasHunk = HUNK.test(lines[at + 2] ?? "");
    return (hasHunk && (!(remOld === 1 && remNew === 1) || sameOrNull)) || (sameOrNull && abPrefixed);
  };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (remOld > 0 || remNew > 0) {
      const nextFile = line.startsWith("--- ") && (lines[at + 1] ?? "").startsWith("+++ ") && nextFileHeader(at);
      const c = line[0];
      if (!nextFile) {
        if (c === " " || line === "") {
          remOld = Math.max(0, remOld - 1);
          remNew = Math.max(0, remNew - 1);
          continue;
        }
        if (c === "-" && remOld > 0) {
          remOld--;
          continue;
        }
        if (c === "+" && remNew > 0) {
          remNew--;
          continue;
        }
        if (c === "\\") continue;
      }
      // The hunk ends early: read this line as a header.
      remOld = 0;
      remNew = 0;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      remOld = hunk[1] === undefined ? 1 : Number(hunk[1]);
      remNew = hunk[2] === undefined ? 1 : Number(hunk[2]);
    } else if (line.startsWith("--- ")) {
      before = name(line.slice(4), "a/");
    } else if (line.startsWith("+++ ")) {
      const after = name(line.slice(4), "b/");
      keep(before !== null && after === "/dev/null" ? before : after);
      before = null;
    }
  }
  return out;
}

/** A patch tool's text, by the keys the hub reads it from (`agent.rs` `patch_input_files`), the first one given. */
const patchText = (input: Record<string, unknown>): string =>
  word(input.patch) || word(input.patchText) || word(input.patch_text) || word(input.input) || word(input.diff);

/**
 * A command split as the node splits it to name it (`crates/node/src/action_label.rs` `pipelines`): outside quotes,
 * pipelines on `&&`, `||`, `;`, a lone `&` and a new line, each of them parts on `|` (and `|&`; never the `|` of a
 * `>|` redirect); a `#` comment dropped. `orElse` when the pipeline runs only if the one before it failed (after `||`).
 * Null when a quote is never closed.
 */
function pipelines(command: string): Pipeline[] | null {
  const out: Pipeline[] = [];
  let pipeline: string[] = [];
  let part = "";
  let single = false;
  let double = false;
  let orElse = false;
  const endPart = () => {
    const text = part.trim().replace(/\\$/, "").trim();
    if (text) pipeline.push(text);
    part = "";
  };
  const endPipeline = (or = false) => {
    endPart();
    if (pipeline.length) {
      out.push({ parts: pipeline, orElse });
      orElse = false;
    }
    // `a ||` and a new line: what follows the line's end is still what runs if `a` failed.
    orElse ||= or;
    pipeline = [];
  };
  // The character before this one when it was an operator's (outside quotes, no `\\` before it), else "".
  let prev = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const after = prev;
    prev = "";
    if (c === "'" && !double) single = !single;
    else if (c === '"' && !single) double = !double;
    else if (c === "\\" && !single) {
      part += c + (command[i + 1] ?? "");
      i++;
      continue;
    }
    if (single || double || c === "'" || c === '"') {
      part += c;
      continue;
    }
    prev = c;
    const next = command[i + 1];
    // A lone `&` (a job sent to the background) ends its pipeline too; never `&&`, `&>`, `>&2`, `2>&1` or `|&`.
    if (c === "\n" || c === ";" || (c === "&" && next !== "&" && next !== ">" && !/[<>|]/.test(after))) endPipeline();
    else if (c === "&" && next === "&") {
      i++;
      endPipeline();
    } else if (c === "|" && after === ">") {
      // `>|` writes over a file even under `noclobber`: one redirect, never a pipe.
      part += c;
      prev = "";
    } else if (c === "|" && next === "|") {
      i++;
      endPipeline(true);
    } else if (c === "|") {
      // `|&` pipes stderr too: a pipe all the same.
      if (next === "&") i++;
      endPart();
    } else if (c === "#" && (!part || /\s$/.test(part))) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    } else part += c;
  }
  if (single || double) return null;
  endPipeline();
  return out;
}

/** A word of a command: its text as a shell gives it, `bare` when no quote or `\` was in it (a glob), `open` when it
 * began outside quotes and with no `\` (a redirect, as the node reads one: `2>"err.log"` is one, `">"x` and `\>x` are
 * not), `unknown` when it names a variable no folder is known for (`$REPO/a.ts`, `${PWD}-old/a.ts`), and `pwd` when it
 * began with `$PWD` and a `/` or nothing follows it: its text then is under the folder the shell was in (`a.ts` of
 * `$PWD/a.ts`, `.` of `$PWD`), not one a wrapper moved to. */
type Word = { text: string; bare: boolean; open: boolean; unknown?: boolean; pwd?: boolean };
/** A command's pipeline: its parts, and whether it runs only if the one before it failed (after `||`). */
type Pipeline = { parts: string[]; orElse: boolean };

/**
 * A part's words, as a shell splits them: quotes keep a word whole and are left out, a `\` keeps what follows it as it
 * is (`my\ notes.md`; in double quotes only `$`, `` ` ``, `"` and `\`). `$HOME` at a word's start (bare or in double
 * quotes) is the home folder (`~`), and `$PWD` there the folder the shell is in (`pwd`, left to be placed once, never
 * joined to it twice); any other expansion leaves the word `unknown`.
 */
function words(part: string): Word[] {
  const out: Word[] = [];
  let cur = "";
  let q: string | null = null;
  let any = false;
  let bare = true;
  let open = true;
  let unknown = false;
  let pwd = false;
  const push = () => {
    // A `$PWD` word is under the folder whatever slashes or quotes follow it (`"$PWD"/a.ts`, `$PWD//a.ts`): never root.
    // Anything else right after it names a folder beside it, not in it (`${PWD}-old/a.ts`, `$PWD.bak`): not known.
    if (pwd && cur && !cur.startsWith("/")) {
      unknown = true;
      cur = `$PWD${cur}`;
    }
    if (cur || any || pwd) out.push({ text: pwd && !unknown ? cur.replace(/^\/+/, "") || "." : cur, bare, open, ...(unknown ? { unknown } : {}), ...(pwd && !unknown ? { pwd } : {}) });
    cur = "";
    any = false;
    bare = true;
    open = true;
    unknown = false;
    pwd = false;
  };
  for (let i = 0; i < part.length; i++) {
    const ch = part[i]!;
    if (q === "'") {
      if (ch === "'") q = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\") {
      const next = part[++i];
      if (cur === "" && !any && !pwd) open = false;
      bare = false;
      if (next === undefined || next === "\n") continue;
      if (q === '"' && !'$`"\\'.includes(next)) cur += ch;
      cur += next;
      continue;
    }
    if (ch === "$") {
      const m = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*)|[{0-9@*#?$!-])/.exec(part.slice(i));
      if (m) {
        const name = m[1] ?? m[2];
        const start = cur === "" && !pwd;
        i += m[0].length - 1;
        if (start && name === "PWD") {
          // What follows is under the folder: `$PWD/a.ts` is `a.ts` there (its leading slashes go as the word ends).
          pwd = true;
        } else if (start && name === "HOME") cur += "~";
        else {
          unknown = true;
          cur += m[0];
        }
        continue;
      }
    }
    if (q === '"') {
      if (ch === '"') q = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (cur === "" && !any && !pwd) open = false;
      q = ch;
      any = true;
      bare = false;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    cur += ch;
  }
  push();
  return out;
}

/** Programs that show a file, and the flags of theirs that take a value (the node's own readers, and `view`). */
const SHOW_CMD: Record<string, readonly string[]> = {
  cat: [],
  head: ["-n", "-c"],
  tail: ["-n", "-c"],
  sed: ["-e", "-f"],
  awk: ["-F", "-v", "-f"],
  nl: [],
  less: [],
  more: [],
  bat: [],
  view: [],
};
/** Shell plumbing a pipeline looks past (`cd` moves where the files after it are). */
const BUILTIN = new Set(["cd", "pushd", "popd", "export", "set", "unset", "source", ".", "true", "false", ":", "echo", "printf", "exit", "local", "trap", "wait", "sleep", "clear", "fi", "done", "esac", "}"]);
/**
 * Words a part may open with before the command it runs (`{ (cd x && …); }`, `then (cd x && …)`, `if cat a`), or be
 * alone (`then` on a line of its own): each opens a block or turns the one open to its body.
 */
const LEAD = /^(\{|then|do|else|elif|if|while|until)(?:\s+|$)/;
/** A loop's head (`for f in a b`, `select x in …`): no command of its own, its body after `do`. */
const LOOP_HEAD = /^(?:for|select)(?:\s|$)/;
/** A `case`'s head (`case $x in`), and an arm's pattern before what it runs (`a)`, `*.md|*.txt)`, `(b)`). */
const CASE_HEAD = /^case\s+\S+\s+in(?:\s+|$)/;
const CASE_ARM = /^\(?[^\s()]+\)\s*/;
/** Words that close a block: an `if`'s, a loop's, a `case`'s. */
const CLOSER: Record<string, Block["kind"]> = { fi: "if", done: "loop", esac: "case" };
/**
 * A block a command is in: an `if`, a loop, a `case` or a brace group. `body` once what it runs is one branch only
 * (after `then`, `else`, `elif`, `do`; any `case` arm; a `{ … }` after `||`), not its condition; `subshell` how many
 * subshells were open where it began, so one opened in a branch reads its own `cd`s in order.
 */
type Block = { kind: "if" | "loop" | "case" | "brace"; body: boolean; subshell: number };
/** What runs a program rather than being one (`sudo`, `env`, `timeout 60`). */
const WRAPPER = new Set(["sudo", "env", "time", "nice", "nohup", "exec", "command", "builtin"]);
/**
 * A redirect word (`>`, `>>`, `>|`, `<`, `2>`, `&>`, `&>>`, `2>&1`), as the node reads one (`action_label.rs`
 * `redirect`): its fd, its operator, and its target when attached.
 */
const REDIRECT = /^(\d*)(&>>?|>>|>\||>|<)(.*)$/;

/**
 * A read found in a command: the file it names (`said`, as given) and its path under the folder it was read in; null
 * when that folder, or the file, is not known (`cd $REPO`, `$X/a.ts`, `cd -`).
 */
type Read = { path: string | null; said: string };

/** A path under a folder: as given when it is absolute or no folder was named (""), null when the folder is not known. */
const under = (dir: string | null, path: string): string | null =>
  /^(\/|~(\/|$)|[a-z]:[\\/])/i.test(path) ? path : dir === null ? null : dir ? absoluteIn(dir, path) : path;

/** Where a part's last `)` outside quotes and with no `\\` before it is, else -1 (`> "out (1).txt"` holds none). */
function lastParen(part: string): number {
  let at = -1;
  let q: string | null = null;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === "\\" && q === '"') i++;
    } else if (ch === "\\") i++;
    else if (ch === "'" || ch === '"') q = ch;
    else if (ch === ")") at = i;
  }
  return at;
}

/**
 * Where a part's last `)` closing a subshell is, else -1: a `)` with nothing after it but the subshell's own redirects
 * and a `&` (`ls) 2>/dev/null`, `ls)>/dev/null`, `ls) >/dev/null 2>&1`, `ls) &>/dev/null`, `ls) > "out (1).txt"`).
 */
function closeAt(part: string): number {
  const at = lastParen(part);
  if (at < 0) return -1;
  const tail = words(part.slice(at + 1));
  for (let i = 0; i < tail.length; i++) {
    const t = tail[i]!;
    if (t.bare && t.text === "&") continue;
    const r = t.open ? REDIRECT.exec(t.text) : null;
    if (!r) return -1;
    if (!r[3] && !tail[++i]) return -1;
  }
  return at;
}

/**
 * The files a command reads, in order, each as the node names that read (`action_label.rs` `command_said`): in each
 * pipeline the first part that is not plumbing, when it shows a file (`cat`, `head`, `tail`, `nl`, `less`, `more`,
 * `bat`, `sed`, `awk`; its last file); the parts after it only filter. `cd`, `pushd`, `popd` and `env -C` move the
 * folder for what follows, a subshell's (`(cd x && …)`) only up to where it closes; a shell's `-c` script is read as
 * a command. A glob, a substitution or `cat` whose output goes into a file is no read.
 */
function execReads(command: string, cwd: string | null, depth = 0): Read[] | null {
  if (depth > 4 || /\$\(|`|<<|[<>]\(/.test(command)) return null;
  const lines = pipelines(command);
  if (!lines) return null;
  const out: Read[] = [];
  // The folder what follows runs in: "" when the call named none, null when it is not known.
  let dir: string | null = cwd;
  // The folders each open subshell, and each `pushd`, left: back when it closes (`)`, `popd`).
  const outer: Array<string | null> = [];
  const pushed: Array<string | null> = [];
  /**
   * Reads one part: true when it ends its pipeline (it ran a program), false when it was plumbing. `branch` when the
   * part runs only on one branch (`then cd x`, `else cd y`, `|| cd z`, a loop's `do cd x`, any later command of those
   * bodies, a `case` arm), so a folder it moves to is not known after it.
   */
  const readPart = (part: string, branch: boolean): boolean => {
    const all = words(part);
    // A brace group's braces (`{ cd x; cat a; }`): its `cd` stays.
    if (all[0]?.bare && all[0].text === "{") all.shift();
    if (all[all.length - 1]?.bare && all[all.length - 1]!.text === "}") all.pop();
    // Redirects: stderr anywhere, and stdout to /dev/null, are nothing; stdout into a file makes `cat` a write.
    const w: Word[] = [];
    let writes = false;
    for (let i = 0; i < all.length; i++) {
      const t = all[i]!;
      const r = t.open ? REDIRECT.exec(t.text) : null;
      if (!r) {
        w.push(t);
        continue;
      }
      const target = r[3] || all[++i]?.text || "";
      const toStdout = r[2]!.startsWith("&") || (r[2] !== "<" && (r[1] === "" || r[1] === "1"));
      // A redirect with no target (`cat a.ts >`) writes nothing, as the node reads it.
      if (toStdout && target && target !== "/dev/null" && !target.startsWith("&")) writes = true;
    }
    // Where this part runs: `env -C dir` moves it for this part alone. A `$PWD` word is the shell's folder, not this.
    let here = dir;
    const place = (x: Word): string | null => (x.unknown ? null : under(x.pwd ? dir : here, x.text));
    let at = 0;
    while (at < w.length) {
      const t = w[at]!.text;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) at++;
      else if (WRAPPER.has(t)) {
        at++;
        while (w[at]?.text.startsWith("-")) {
          const flag = w[at]!;
          const chdir = t === "env" ? /^(?:-C|--chdir=?)(.*)$/.exec(flag.text) : null;
          if (chdir) {
            const to = chdir[1] ? flag : w[at + 1];
            const path = chdir[1] ? chdir[1] : to?.text;
            here = !to || !path || to.unknown ? null : under(to.pwd ? dir : here, path);
            at += chdir[1] ? 1 : 2;
          } else at += /^-(u|g|p|C|n)$/.test(flag.text) ? 2 : 1;
        }
      } else if (t === "timeout" || t === "gtimeout") {
        at++;
        while (w[at]?.text.startsWith("-")) at += /^(-s|-k|--signal|--kill-after)$/.test(w[at]!.text) ? 2 : 1;
        at++;
      } else break;
    }
    const head = w[at];
    if (!head) return false;
    const program = head.text.replace(/^.*\//, "");
    const args = w.slice(at + 1);
    if (branch && (program === "cd" || program === "pushd" || program === "popd")) {
      // A folder moved on one branch only: where what follows runs is not known; after a `pushd` or `popd` there, nor
      // is where any `popd` after it comes back to.
      if (program !== "cd") pushed.fill(null);
      if (program === "pushd") pushed.push(null);
      dir = null;
      return false;
    }
    if (program === "cd" || program === "pushd") {
      const to = args.find((x) => !x.text.startsWith("-") && !/^\+\d+$/.test(x.text));
      if (program === "pushd" && (!to || args.some((x) => /^[+-]\d+$/.test(x.text)))) {
        // A stack turn (`+1`, `-0`) or a bare `pushd` (a swap) moves to another of the stack and turns it, never
        // growing it: where it goes, and where any `popd` comes back to, are not known.
        pushed.fill(null);
        dir = null;
        return false;
      }
      // `pushd -n x` grows the stack with x, below the folder it leaves as it is: what `popd` comes back to is not known.
      const noMove = program === "pushd" && args.some((x) => x.text === "-n");
      if (program === "pushd") pushed.push(noMove ? null : dir);
      // `cd` alone goes home; `cd -` and `pushd -n` go where this command does not say.
      if (noMove || args.some((x) => x.text === "-")) dir = null;
      else dir = !to ? "~" : place(to);
      return false;
    }
    if (program === "popd") {
      // `popd +N`, `-N` or `-n` takes another of the stack, or none: not known.
      dir = !args.length && pushed.length ? (pushed.pop() ?? null) : null;
      return false;
    }
    if (BUILTIN.has(program)) return false;
    if (program === "bash" || program === "sh" || program === "zsh") {
      const c = args.findIndex((x) => x.text === "-c" || x.text === "-lc");
      const script = c >= 0 ? args[c + 1]?.text : undefined;
      const inner = script ? execReads(script, here, depth + 1) : null;
      if (inner) out.push(...inner);
      return true;
    }
    const takes = SHOW_CMD[program];
    // `cat > f` writes f (the node says "Wrote f"); any other reader's output into a file is still its read.
    if (!takes || (program === "cat" && writes)) return true;
    if (program === "sed" && args.some((x) => x.text.startsWith("-i"))) return true;
    const positional: Word[] = [];
    for (let i = 0; i < args.length; i++) {
      const x = args[i]!;
      if (x.text.startsWith("-") && x.text.length > 1) {
        if (takes.includes(x.text)) i++;
        continue;
      }
      positional.push(x);
    }
    const scripted = (program === "sed" || program === "awk") && !args.some((x) => x.text === "-e" || x.text === "-f");
    const files = scripted ? positional.slice(1) : positional;
    const file = [...files].reverse().find((x) => !/^[\d+]+$/.test(x.text));
    // No file: it passes on what it is given (`… | head`), as plumbing does.
    if (!file || file.text === "-") return false;
    if (file.bare && /[*?[]/.test(file.text)) return true;
    out.push({ path: place(file), said: file.text });
    return true;
  };
  // The blocks open where each part runs, innermost last.
  const blocks: Block[] = [];
  /** The innermost block open at this subshell depth, of a kind (any, left out). */
  const innermost = (kind?: Block["kind"]): Block | undefined => {
    for (let i = blocks.length - 1; i >= 0 && blocks[i]!.subshell === outer.length; i--) if (!kind || blocks[i]!.kind === kind) return blocks[i];
    return undefined;
  };
  /** Closes the innermost block of a kind at this depth, and any opened inside it. */
  const close = (kind: Block["kind"]) => {
    const b = innermost(kind);
    if (b) blocks.length = blocks.lastIndexOf(b);
  };
  for (const { parts, orElse } of lines) {
    let done = false;
    // After `||` the pipeline runs on one branch only, at the depth it began: a subshell it opens reads in order.
    const base = outer.length;
    const inBody = () => (orElse && outer.length === base) || blocks.some((b) => b.body && b.subshell === outer.length);
    for (const raw of parts) {
      // A subshell's parentheses: what it runs is read, and the folder it was opened in is back where it closes. A
      // keyword before it opens a block or turns one to its body (`if`, `then`, `do`, `{`, `case x in`, an arm's `a)`).
      let part = raw.trim();
      for (;;) {
        const lead = LEAD.exec(part);
        if (lead) {
          const word = lead[1]!;
          if (word === "if") blocks.push({ kind: "if", body: false, subshell: outer.length });
          else if (word === "while" || word === "until") blocks.push({ kind: "loop", body: false, subshell: outer.length });
          else if (word === "{") blocks.push({ kind: "brace", body: orElse && outer.length === base, subshell: outer.length });
          else {
            const b = innermost(word === "do" ? "loop" : "if");
            if (b) b.body = true;
          }
          part = part.slice(lead[0].length);
        } else if (LOOP_HEAD.test(part)) {
          blocks.push({ kind: "loop", body: false, subshell: outer.length });
          part = "";
        } else if (CASE_HEAD.test(part)) {
          blocks.push({ kind: "case", body: true, subshell: outer.length });
          part = part.replace(CASE_HEAD, "");
        } else if (innermost()?.kind === "case" && CASE_ARM.test(part)) part = part.replace(CASE_ARM, "");
        else if (part.startsWith("(")) {
          part = part.slice(1);
          outer.push(dir);
        } else break;
        part = part.trimStart();
      }
      // `fi`, `done`, `esac` and `}` close their block (what follows them is the block's redirects, or nothing).
      const first = /^\S+/.exec(part)?.[0] ?? "";
      const branch = inBody();
      if (CLOSER[first]) close(CLOSER[first]!);
      else if (first === "}") close("brace");
      let closes = 0;
      for (let at = closeAt(part); at >= 0; at = closeAt(part)) {
        part = part.slice(0, at).trimEnd();
        closes++;
      }
      // A `)` closing a subshell this command never opened (`cat a.ts)`): its part's folder is not known.
      const unmatched = closes > outer.length;
      const was = dir;
      if (unmatched) dir = null;
      if (!done && part) done = readPart(part, branch);
      if (unmatched) dir = was;
      for (; closes > 0 && outer.length; closes--) {
        // The blocks opened inside the subshell close with it.
        while (blocks.length && blocks[blocks.length - 1]!.subshell >= outer.length) blocks.pop();
        dir = outer.pop() ?? null;
      }
    }
  }
  return out;
}

/**
 * The file a command read, as its line names it (`parts.file`), else (a line that names none) the first it read. A read
 * the line does not name is never opened in its place, nor one whose folder is not known: null.
 */
function execFile(command: string, cwd: string, file?: string): ActionFileTarget | null {
  const reads = execReads(command, cwd);
  if (!reads?.length) return null;
  const at = file ? pickAt(reads.map((r) => r.path ?? r.said), file) : 0;
  const path = at < 0 ? null : reads[at]!.path;
  return path ? { path } : null;
}

/**
 * Of several files a call names, where the one the line names is (by its whole name, else its last part): -1 when it
 * names none of them. A line that names no file: the only one, when there is one.
 */
function pickAt(paths: string[], file: string | undefined): number {
  if (!file) return paths.length === 1 ? 0 : -1;
  const exact = paths.findIndex((p) => p === file || p.endsWith(`/${file}`));
  if (exact >= 0) return exact;
  const base = nameOf(file);
  return paths.findIndex((p) => nameOf(p) === base);
}

/** Of several files a call names, the one the line names, else (a line that names none) the only one; never another. */
function pick(paths: string[], file: string | undefined): string | null {
  const at = pickAt(paths, file);
  return at < 0 ? null : paths[at]!;
}

/**
 * Where an action's file is, from what it was given: the engine's `{ kind: "readFile" | "writeFile" | "editFile" |
 * "applyPatch", path }`; a Pill call to `files_read_from_node` (its `path`, `node`, `place`), alone or through
 * `tool_run`; an Antigravity or other call's `AbsolutePath`, `TargetFile`, `file_path`, `filePath` or `path`; and a
 * command that shows one file (`cat`, `head`, `tail`, `sed`, `nl`, `less`, `bat`, `view`), under its `cwd`. `parts`,
 * when known, picks the line's own file of a patch that names several (its `paths`, or its patch text's). Null when none
 * is named.
 */
export function fileTargetOfInput(input: unknown, parts?: Pick<FileActionParts, "file"> | null): ActionFileTarget | null {
  const call = obj(input);
  if (!call) return null;
  const kind = word(call.kind);
  if (kind === "readFile" || kind === "writeFile" || kind === "editFile" || kind === "applyPatch") {
    const path = word(call.path) || word(call.file_path) || word(call.filePath);
    if (path) return { path };
    const listed = Array.isArray(call.paths) ? call.paths.map(word).filter(Boolean) : [];
    if (listed.length) {
      const got = pick(listed, parts?.file);
      return got ? { path: got } : null;
    }
    const patch = patchText(call);
    const got = patch ? pick(patchFiles(patch), parts?.file) : null;
    return got ? { path: got } : null;
  }
  if (kind === "exec") {
    const command = word(call.command) || word(call.cmd);
    return command ? execFile(command, word(call.cwd) || word(call.workdir), parts?.file) : null;
  }
  if (kind === "search" || kind === "glob" || kind === "webFetch" || kind === "webSearch") return null;
  const inner = obj(call.input);
  if (kind === "mcp") {
    const tool = toolName(word(call.tool));
    if (tool === "files_read_from_node" && inner) return fromFields(inner);
    if (tool === "tool_run" && inner && toolName(ranName(inner)) === "files_read_from_node") {
      const args = obj(inner.args) ?? obj(inner.arguments) ?? obj(inner.input);
      return args ? fromFields(args) : null;
    }
    return null;
  }
  if (kind === "unknown") {
    const name = toolName(word(call.name));
    if (name && NEVER_TOOLS.test(name)) return null;
    if (!inner) return null;
    if (name === "apply_patch" || name === "applypatch") {
      const listed = pathList(inner.paths);
      const got = pick(listed.length ? listed : patchFiles(patchText(inner)), parts?.file);
      if (got) return { path: got };
    }
    // A command run through a harness's own tool (`run_command`'s `CommandLine`).
    const line = word(inner.CommandLine) || word(inner.command);
    if (line && !fromFields(inner)) return execFile(line, word(inner.Cwd) || word(inner.cwd), parts?.file);
    return fromFields(inner);
  }
  // A call as its harness gave it, with no engine kind (`{ file_path }`).
  return kind ? null : fromFields(call);
}

/** A list of paths, each trimmed, the blank ones and the second of a pair left out, in order. */
const pathList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map(word).filter(Boolean))] : []);

/**
 * Every file a patch changes, in order, each as a target of its own (HM-17 P2-5). With `paths` (the engine's
 * `{ kind: "applyPatch", paths }`, or a harness's own `apply_patch` call with `paths`): every one of them that is
 * valid, in order, even one alone; callers ask `fileTargetOfInput` first, so a lone file is its chip there. Without
 * `paths`, the files its patch text names (`patch`, `patchText`, `patch_text`, `input`, `diff`; `patchFiles`), only when it names two or
 * more: a patch text of one file is `fileTargetOfInput`'s, so this is empty for it. Empty for any other call.
 */
export function fileTargetsOfInput(input: unknown): ActionFileTarget[] {
  const call = obj(input);
  if (!call) return [];
  const kind = word(call.kind);
  let given: Record<string, unknown> | null = null;
  if (kind === "applyPatch") given = call;
  else if (kind === "unknown") {
    const name = toolName(word(call.name));
    if (name === "apply_patch" || name === "applypatch") given = obj(call.input);
  }
  if (!given) return [];
  const listed = pathList(given.paths);
  if (listed.length) return listed.map((path) => ({ path }));
  const patch = patchText(given);
  const files = patch ? patchFiles(patch).filter(Boolean) : [];
  return files.length >= 2 ? files.map((path) => ({ path })) : [];
}

/** How a node or a place is looked up: the device's copy's rows, as the caller holds them. */
export interface NodeLookup {
  nodes?: ReadonlyArray<Record<string, unknown>> | null;
  place?: (id: string) => Record<string, unknown> | null | undefined;
}

/**
 * The machine an action's file is on, as an id where one is known: the node it named (by its id, or by its name
 * among `nodes`, else as named for the hub to read), else its place's node; null when it named neither (the thread's
 * own machine).
 */
export function resolveActionNode(target: Pick<ActionFileTarget, "node" | "place"> | null | undefined, lookup: NodeLookup = {}): string | null {
  if (!target) return null;
  const node = word(target.node);
  if (node) {
    if (/^nod_[0-9A-HJKMNP-TV-Z]{26}$/.test(node)) return node;
    const low = node.toLowerCase();
    const found = (lookup.nodes ?? []).find((r) => word(r.name).toLowerCase() === low || word(r.id) === node);
    return found ? word(found.id) || node : node;
  }
  const place = word(target.place);
  if (place && lookup.place) {
    try {
      const at = lookup.place(place);
      const on = word(at?.node);
      if (on) return on;
    } catch {
      // Not held: the thread's own machine.
    }
  }
  return null;
}
