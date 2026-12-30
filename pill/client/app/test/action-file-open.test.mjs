// A file an action read or wrote, opened from its line (thread/actionFile.ts; Step 0 spec waves/active #36612): which
// lines split into a verb and a file chip, and which never do (the harness's own plumbing, a failure, a search, a
// deliverable, words that name no file); the icon each kind of file has; where the file is from what each harness's
// call was given (the engine's kinds, a Pill call alone or through tool_run, Antigravity's fields, a command that shows
// one file under its cwd, a patch); and the machine it is on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const F = await load("thread/actionFile");
const L = await load("files/fileLinks");
const SPRITE = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/design/sprite.svg"), "utf8");

const line = (text, more = {}) => ({ kind: "action", text, state: "done", ...more });
const parts = (text, more) => F.fileActionParts(line(text, more));

test("a line that read or wrote one file splits into its verb and its file", () => {
  assert.deepEqual(parts("Read contact-01.jpg", { category: "read", toolId: "read_file" }), { verb: "Read", file: "contact-01.jpg", kind: "read" });
  assert.deepEqual(parts("Read score-r2.mp3", { category: "read", toolId: "Read" }), { verb: "Read", file: "score-r2.mp3", kind: "read" });
  assert.deepEqual(parts("Edited Thread.tsx", { category: "edit", toolId: "edit_file" }), { verb: "Edited", file: "Thread.tsx", kind: "edit" });
  assert.deepEqual(parts("Wrote spec.md", { category: "edit", toolId: "Write" }), { verb: "Wrote", file: "spec.md", kind: "edit" });
  assert.deepEqual(parts("Edited blocks.ts", { category: "edit", toolId: "MultiEdit" }), { verb: "Edited", file: "blocks.ts", kind: "edit" });
  assert.deepEqual(parts("Edited lib.rs", { category: "edit", toolId: "apply_patch" }), { verb: "Edited", file: "lib.rs", kind: "edit" });
  assert.deepEqual(parts("Edited run.ipynb", { category: "edit", toolId: "NotebookEdit" }), { verb: "Edited", file: "run.ipynb", kind: "edit" });
  assert.deepEqual(parts("Edited Thread.tsx", { category: "edit", toolId: "str_replace" }), { verb: "Edited", file: "Thread.tsx", kind: "edit" });
  // A path as the line names it, kept whole.
  assert.deepEqual(parts("Read crates/hub/src/transcripts.rs"), { verb: "Read", file: "crates/hub/src/transcripts.rs", kind: "read" });
  // Running: the chip is there from the start.
  assert.deepEqual(parts("Reading notes.md", { state: "running", category: "read", toolId: "read_file" }), { verb: "Reading", file: "notes.md", kind: "read" });
});

test("each harness's file tools split, by their bare names", () => {
  // Claude Code, Codex, OpenCode and Pi: the engine's tools.
  for (const toolId of ["Read", "read_file", "readFile", "view", "View", "cat", "NotebookRead"]) {
    assert.equal(parts("Read a.ts", { toolId })?.file, "a.ts", toolId);
  }
  // Antigravity's.
  assert.equal(parts("Viewed Thread.tsx", { toolId: "view_file" })?.kind, "read");
  for (const toolId of ["write_to_file", "replace_file_content", "multi_replace_file_content"]) assert.equal(parts("Edited Thread.tsx", { toolId })?.kind, "edit", toolId);
  // Pill's own read of a machine's file, its MCP prefixes off, and the same through tool_run.
  for (const toolId of ["files_read_from_node", "mcp__pill__files_read_from_node", "pill:files_read_from_node", "mcp_pill_files_read_from_node", "tool_run", "mcp__pill__tool_run"]) {
    assert.deepEqual(parts("Read report.pdf", { category: "read", toolId }), { verb: "Read", file: "report.pdf", kind: "read" }, toolId);
  }
});

test("a command splits only when its line says it read or watched one file", () => {
  assert.deepEqual(parts("Read server.log", { category: "read", toolId: "exec" }), { verb: "Read", file: "server.log", kind: "read" });
  assert.deepEqual(parts("Watching build.log", { state: "running", category: "run", toolId: "Bash" }), { verb: "Watching", file: "build.log", kind: "read" });
  assert.equal(parts("Ran build.sh", { category: "run", toolId: "exec" }), null);
  assert.equal(parts("Edited a.ts", { category: "edit", toolId: "exec" }), null);
});

test("plumbing, failures, searches, the app's own and words that name no file never split", () => {
  assert.equal(parts("Read tool output", { category: "read", toolId: "read_file", visibility: "internal" }), null);
  assert.equal(parts("Read tool schema", { category: "other", toolId: "tool_find" }), null);
  assert.equal(parts("Loaded a skill", { category: "other", toolId: "Skill" }), null);
  assert.equal(parts("Read blocks.ts", { category: "read", toolId: "read_file", visibility: "internal" }), null);
  assert.equal(parts("Read missing.ts", { state: "failed", category: "read", toolId: "read_file" }), null);
  for (const words of ["file", "files", "JSON", "git history", "a commit", "git blame", "deliverable", "code", "Rust code", "dependencies", "changes", "4 files", "the plan"]) {
    assert.equal(parts(`Read ${words}`), null, words);
    assert.equal(parts(`Read ${words}`, { category: "read", toolId: "read_file" }), null, words);
  }
  for (const toolId of ["Grep", "Glob", "list_dir", "files_list_on_node", "mcp__pill__files_find", "grep_search", "deliverable_register", "mcp__pill__deliverable_commit", "page_create", "wiki_read", "board_read", "WebFetch"]) {
    assert.equal(parts("Read a.ts", { toolId }), null, toolId);
  }
  // A tool the list doesn't know: never guessed.
  assert.equal(parts("Read rules.md", { category: "wiki", toolId: "something_else" }), null);
  // Not an action at all, and lines that name a link or a thing.
  assert.equal(F.fileActionParts({ kind: "thought", text: "Read a.ts" }), null);
  assert.equal(F.fileActionParts(null), null);
  assert.equal(parts("Opened https://pill.dev/a.html", { category: "web" }), null);
  assert.equal(parts("Searched for blocks.ts", { category: "search" }), null);
  assert.equal(parts("Ran tests"), null);
  assert.equal(parts("Posted to waves/active", { category: "board", toolId: "board_post" }), null);
  // An older line, no tool: by its words' kind alone.
  assert.equal(parts("Read blocks.ts")?.file, "blocks.ts");
  assert.equal(parts("Edited blocks.ts")?.kind, "edit");
});

test("a line's mark by what its file is: a picture, a recording, a film, anything else; anything written the pen", () => {
  for (const f of ["a.jpg", "a.JPEG", "a.png", "a.gif", "a.webp", "a.svg", "a.avif", "a.heic", "a.heif"]) assert.equal(F.fileKindIcon(f, "read"), "i-image", f);
  for (const f of ["a.mp3", "a.m4a", "a.wav", "a.ogg", "a.oga", "a.opus", "a.aac", "a.flac", "a.weba"]) assert.equal(F.fileKindIcon(f, "read"), "i-speak", f);
  for (const f of ["a.mp4", "a.m4v", "a.webm", "a.mov"]) assert.equal(F.fileKindIcon(f, "read"), "i-play", f);
  for (const f of ["a.ts", "a.md", "a.pdf", "a.docx", "a.xlsx", "Makefile.am"]) assert.equal(F.fileKindIcon(f, "read"), "i-doc", f);
  for (const f of ["a.png", "a.mp3", "a.ts"]) assert.equal(F.fileKindIcon(f, "edit"), "i-edit", f);
  for (const icon of ["i-image", "i-speak", "i-play", "i-doc", "i-edit", "i-open"]) assert.ok(SPRITE.includes(`id="${icon}"`), `${icon} is a symbol in sprite.svg`);
});

test("the file is placed from the engine's kinds of call", () => {
  assert.deepEqual(F.fileTargetOfInput({ kind: "readFile", path: "/work/contact-01.jpg" }), { path: "/work/contact-01.jpg" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "writeFile", path: "docs/spec.md", content: "…" }), { path: "docs/spec.md" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "editFile", path: "src/thread/Thread.tsx", old_string: "a", new_string: "b" }), { path: "src/thread/Thread.tsx" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", path: "src/lib.rs" }), { path: "src/lib.rs" });
  // A patch that names its files inside: the line's own, else the only one.
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** Add File: src/b.ts\n+x\n*** End Patch";
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", patch }, { file: "b.ts" }), { path: "src/b.ts" });
  assert.equal(F.fileTargetOfInput({ kind: "applyPatch", patch }), null);
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", patch: "--- a/x.rs\n+++ b/x.rs\n@@\n" }), { path: "x.rs" });
  // A harness's patch of several files, typed with every file in `paths` (HM-17 P2-5): the line's own, else none;
  // its line says how many files, and is no file's chip.
  const paths = ["src/a.ts", "docs/Final Draft.md"];
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", paths }, { file: "a.ts" }), { path: "src/a.ts" });
  assert.equal(F.fileTargetOfInput({ kind: "applyPatch", paths }), null);
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", paths: ["src/a.ts", ""] }), { path: "src/a.ts" });
  assert.equal(parts("Edited 2 files", { category: "edit", toolId: "apply_patch" }), null);
  // A patch of several files opens each of them: every file in its `paths` a target of its own (HM-17 P2-5).
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", paths }), [{ path: "src/a.ts" }, { path: "docs/Final Draft.md" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", paths: [" src/a.ts ", "", "  ", "src/b.ts", "src/a.ts", 7, null] }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", paths: ["only.rs"] }), [{ path: "only.rs" }]);
  // No `paths`: the patch text's files, when it names two or more; one is fileTargetOfInput's.
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", patch }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", paths: [], patch }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", patch: "--- a/x.rs\n+++ b/x.rs\n@@\n" }), []);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", path: "src/lib.rs" }), []);
  // A harness's own apply_patch, by its name: its `paths`, else its patch text (`patch`, `patchText`, `input`).
  assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "apply_patch", input: { paths: ["a.rs", "b.rs"] } }), [{ path: "a.rs" }, { path: "b.rs" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "ApplyPatch", input: { patchText: patch } }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "apply_patch", input: { input: patch } }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  // Anything else names no list of files.
  assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "edit_file", input: { paths: ["a.rs", "b.rs"] } }), []);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "editFile", path: "a.rs" }), []);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "search", pattern: "x", paths: ["a", "b"] }), []);
  assert.deepEqual(F.fileTargetsOfInput(null), []);
  assert.deepEqual(F.fileTargetsOfInput("a.ts"), []);
  // Kinds that name no one file.
  assert.equal(F.fileTargetOfInput({ kind: "search", pattern: "TODO", path: "src" }), null);
  assert.equal(F.fileTargetOfInput({ kind: "glob", pattern: "*.ts", path: "src" }), null);
  assert.equal(F.fileTargetOfInput({ kind: "webFetch", url: "https://pill.dev/a.html" }), null);
  assert.equal(F.fileTargetOfInput(null), null);
  assert.equal(F.fileTargetOfInput("a.ts"), null);
  assert.equal(F.fileTargetOfInput({ kind: "readFile" }), null);
});

test("a patch's text names its files as the hub reads them (agent.rs patch_files, hunks counted), never a hunk's own lines", () => {
  // The hub's own fixtures (crates/proto/src/agent.rs `a_patch_text_names_its_files`).
  const codex = "*** Begin Patch\n*** Add File: src/new.rs\n+fn main() {}\n*** Update File: src/lib.rs\n*** Move to: src/core.rs\n@@\n-a\n+++ not a file\n*** Delete File: docs/Old Notes.md\n*** Update File: src/lib.rs\n*** End Patch\n";
  assert.deepEqual(F.patchFiles(codex), ["src/new.rs", "src/lib.rs", "src/core.rs", "docs/Old Notes.md"]);
  const unified = "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\t2026-12-21 10:00\n+++ b/src/a.rs\t2026-12-21 10:01\n@@ -1 +1 @@\n-x\n+y\n--- /dev/null\n+++ b/src/new.rs\n@@ -0,0 +1 @@\n+z\n--- a/src/gone.rs\n+++ /dev/null\n@@ -1 +0,0 @@\n-w\n";
  assert.deepEqual(F.patchFiles(unified), ["src/a.rs", "src/new.rs", "src/gone.rs"]);
  assert.deepEqual(F.patchFiles("just words"), []);
  assert.deepEqual(F.patchFiles(""), []);
  // Windows line ends read the same.
  assert.deepEqual(F.patchFiles(codex.replace(/\n/g, "\r\n")), ["src/new.rs", "src/lib.rs", "src/core.rs", "docs/Old Notes.md"]);
  assert.deepEqual(F.patchFiles(unified.replace(/\n/g, "\r\n")), ["src/a.rs", "src/new.rs", "src/gone.rs"]);
  // A bare `@@` (no counts) still names its file.
  assert.deepEqual(F.patchFiles("--- a/x.rs\n+++ b/x.rs\n@@\n"), ["x.rs"]);

  // One file whose hunk removes a line `-- old` and adds `++ counter`: its body is counted by its header, so those
  // lines (`--- old`, `+++ counter`) are its text, never a file.
  const one = "--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,3 +1,3 @@\n keep\n--- old\n+++ counter\n\\ No newline at end of file\n tail\n";
  assert.deepEqual(F.patchFiles(one), ["src/c.ts"]);
  assert.deepEqual(F.patchFiles(one.replace(/\n/g, "\r\n")), ["src/c.ts"]);
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", patch: one }), { path: "src/c.ts" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "apply_patch", input: { input: one } }), { path: "src/c.ts" });
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", patch: one }), []);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "apply_patch", input: { patchText: one } }), []);
  // A blank context line (its space trimmed) is still counted as one.
  const blank = "--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,3 +1,3 @@\n keep\n\n--- old\n+++ counter\n";
  assert.deepEqual(F.patchFiles(blank), ["src/c.ts"]);

  // Several files, the first one's hunk holding `---` and `+++` lines before the second file's header.
  const many = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n--- x\n+++ y\n ctx\ndiff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -3 +3,2 @@\n-q\n+++ r\n+s\n";
  assert.deepEqual(F.patchFiles(many), ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(F.fileTargetsOfInput({ kind: "applyPatch", patch: many }), [{ path: "src/a.ts" }, { path: "src/b.ts" }]);
  assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", patch: many }, { file: "b.ts" }), { path: "src/b.ts" });
  assert.equal(F.fileTargetOfInput({ kind: "applyPatch", patch: many }), null);
  // A header that overcounts its body: the next file's header still ends the hunk and is read.
  const over = "--- a/a.rs\n+++ b/a.rs\n@@ -1,5 +1,5 @@\n-a\n+b\ndiff --git a/b.rs b/b.rs\n--- a/b.rs\n+++ b/b.rs\n@@ -1 +1 @@\n-c\n+d\n";
  assert.deepEqual(F.patchFiles(over), ["a.rs", "b.rs"]);
  // ... with a blank line and no `diff --git` before it,
  const spaced = "--- a/a.rs\n+++ b/a.rs\n@@ -1,4 +1,4 @@\n-a\n+b\n\n--- a/b.rs\n+++ b/b.rs\n@@ -1 +1 @@\n-c\n+d\n";
  assert.deepEqual(F.patchFiles(spaced), ["a.rs", "b.rs"]);
  // ... on one side only,
  const after = "--- a/a.rs\n+++ b/a.rs\n@@ -1 +1,3 @@\n-a\n+b\n--- a/b.rs\n+++ b/b.rs\n@@ -1 +1 @@\n-c\n+d\n";
  assert.deepEqual(F.patchFiles(after), ["a.rs", "b.rs"]);
  // ... or a `-` / `+` it has no room left for, ending at a deleted file.
  const gone = "--- a/a.rs\n+++ b/a.rs\n@@ -1 +1,3 @@\n-a\n+b\n--- a/gone.rs\n+++ /dev/null\n";
  assert.deepEqual(F.patchFiles(gone), ["a.rs", "gone.rs"]);
  // A removed `-- x` and added `++ y` that are exactly what the hunk still owes before its next hunk: its text.
  const exact = "--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n--- old\n+++ new\n@@ -5 +5 @@\n-p\n+q\n";
  assert.deepEqual(F.patchFiles(exact), ["x.rs"]);
  // A header overcounting by exactly the one removed and one added line still owed: a `---`, `+++` pair naming one
  // file (or `/dev/null` on one side) is the next file's (agent.rs, the same fixtures),
  const over11 = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- a/b.rs\n+++ b/b.rs\n@@ -1 +1 @@\n-c\n+d\n";
  assert.deepEqual(F.patchFiles(over11), ["a.rs", "b.rs"]);
  assert.deepEqual(F.patchFiles(over11.replace(/\n/g, "\r\n")), ["a.rs", "b.rs"]);
  // ... with a bare `@@` after it, or none (a truncated patch),
  const bare = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- a/b.rs\n+++ b/b.rs\n@@\n-c\n+d\n";
  assert.deepEqual(F.patchFiles(bare), ["a.rs", "b.rs"]);
  const cut = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- a/b.rs\n+++ b/b.rs\n";
  assert.deepEqual(F.patchFiles(cut), ["a.rs", "b.rs"]);
  // ... a file it adds or deletes, with a hunk after it or none.
  const added = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- /dev/null\n+++ b/new.rs\n@@ -0,0 +1 @@\n+z\n";
  assert.deepEqual(F.patchFiles(added), ["a.rs", "new.rs"]);
  assert.deepEqual(F.patchFiles("--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- /dev/null\n+++ b/new.rs\n"), ["a.rs", "new.rs"]);
  const deleted = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- a/gone.rs\n+++ /dev/null\n@@ -1 +0,0 @@\n-w\n";
  assert.deepEqual(F.patchFiles(deleted), ["a.rs", "gone.rs"]);
  assert.deepEqual(F.patchFiles("--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n-a\n+b\n--- a/gone.rs\n+++ /dev/null\n"), ["a.rs", "gone.rs"]);
  // A hunk's own removed `-- x ` and added `++ x` (no `a/`, `b/`) stay its text, owed or not,
  const trailing = "--- a/x.rs\n+++ b/x.rs\n@@ -1,2 +1,2 @@\n ctx\n--- x \n+++ x\n";
  assert.deepEqual(F.patchFiles(trailing), ["x.rs"]);
  const wide = "--- a/x.rs\n+++ b/x.rs\n@@ -1,3 +1,3 @@\n--- x \n+++ x\n tail\n";
  assert.deepEqual(F.patchFiles(wide), ["x.rs"]);
  // ... as do empty headers and a `/dev/null` on both sides, before a next hunk.
  const empty = "--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n--- \n+++ \n@@ -5 +5 @@\n-p\n+q\n";
  assert.deepEqual(F.patchFiles(empty), ["x.rs"]);
  const nulls = "--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n--- /dev/null\n+++ /dev/null\n@@ -5 +5 @@\n-p\n+q\n";
  assert.deepEqual(F.patchFiles(nulls), ["x.rs"]);
  // A header naming no file is still the `apply_patch` form: its diff lines are its text (agent.rs, the same).
  assert.deepEqual(F.patchFiles("*** Update File:   \n--- a/x.rs\n+++ b/x.rs\n"), []);
});

test("a patch tool's text is read from every key the hub reads it from, and its own `paths` first", () => {
  const one = "--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,3 +1,3 @@\n keep\n--- old\n+++ counter\n tail\n";
  for (const key of ["patch", "patchText", "patch_text", "input", "diff"]) {
    assert.deepEqual(F.fileTargetOfInput({ kind: "applyPatch", [key]: one }), { path: "src/c.ts" }, key);
    assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "apply_patch", input: { [key]: one } }), { path: "src/c.ts" }, key);
    assert.deepEqual(F.fileTargetsOfInput({ kind: "unknown", name: "apply_patch", input: { [key]: one } }), [], key);
  }
  // A harness's own `apply_patch` with `paths`: a lone one is its chip, several are picked by the line's file.
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "apply_patch", input: { paths: ["src/a.rs"] } }), { path: "src/a.rs" });
  const listed = { kind: "unknown", name: "apply_patch", input: { paths: ["src/a.rs", "docs/b.md"], patchText: one } };
  assert.equal(F.fileTargetOfInput(listed), null);
  assert.deepEqual(F.fileTargetOfInput(listed, { file: "b.md" }), { path: "docs/b.md" });
  assert.deepEqual(F.fileTargetsOfInput(listed), [{ path: "src/a.rs" }, { path: "docs/b.md" }]);
});

test("Pill's files_read_from_node, alone and through tool_run, with the machine or place it named", () => {
  assert.deepEqual(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "files_read_from_node", input: { node: "Rowan's MacBook Pro", path: "~/Desktop/master.mp3" } }), { path: "~/Desktop/master.mp3", node: "Rowan's MacBook Pro" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "mcp__pill__files_read_from_node", input: { place: "plc_01M90GF409V5KE71TTKBFF69GW", path: "/srv/a.png" } }), { path: "/srv/a.png", place: "plc_01M90GF409V5KE71TTKBFF69GW" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "tool_run", input: { name: "files_read_from_node", args: { node: "hub", path: "/kept/a.pdf" } } }), { path: "/kept/a.pdf", node: "hub" });
  // Another Pill tool, or another tool through tool_run: no file.
  assert.equal(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "files_list_on_node", input: { path: "/srv" } }), null);
  assert.equal(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "tool_run", input: { name: "files_find", args: { path: "/srv" } } }), null);
  assert.equal(F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "deliverable_register", input: { path: "/srv/a.png" } }), null);
});

test("a tool_run names its tool by tool where its name is left out or blank", () => {
  const args = { node: "hub", path: "/kept/a.pdf" };
  const ran = (input) => F.fileTargetOfInput({ kind: "mcp", server: "pill", tool: "tool_run", input: { args, ...input } });
  const read = "files_read_from_node";
  for (const named of [{ tool: read }, { tool: ` mcp__pill__${read} ` }, { name: null, tool: read }, { name: "", tool: read }, { name: " \n", tool: read }, { name: read, tool: "files_find" }, { name: read, tool: " " }]) {
    assert.deepEqual(ran(named), { path: "/kept/a.pdf", node: "hub" }, JSON.stringify(named));
  }
  // A name that says something wins, one of another kind is never passed over, and a blank or other tool names no read.
  for (const named of [{ name: "files_find", tool: read }, { name: 7, tool: read }, { name: {}, tool: read }, { tool: "files_find" }, { tool: " " }, { tool: 7 }, {}]) {
    assert.equal(ran(named), null, JSON.stringify(named));
  }
});

test("Antigravity's and other harnesses' own fields", () => {
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "view_file", input: { AbsolutePath: "/repo/src/thread/Thread.tsx", StartLine: 1, EndLine: 200 } }), { path: "/repo/src/thread/Thread.tsx" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "replace_file_content", input: { TargetFile: "/repo/a.css", Instruction: "tidy" } }), { path: "/repo/a.css" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "Read", input: { file_path: "/repo/a.md" } }), { path: "/repo/a.md" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "read", input: { filePath: "/repo/b.md" } }), { path: "/repo/b.md" });
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "NotebookEdit", input: { notebook_path: "/repo/n.ipynb" } }), { path: "/repo/n.ipynb" });
  assert.deepEqual(F.fileTargetOfInput({ file_path: "/repo/raw.ts" }), { path: "/repo/raw.ts" });
  // A search or a listing by its own name: never.
  assert.equal(F.fileTargetOfInput({ kind: "unknown", name: "grep_search", input: { SearchPath: "/repo", Query: "x" } }), null);
  assert.equal(F.fileTargetOfInput({ kind: "unknown", name: "list_dir", input: { path: "/repo" } }), null);
  assert.equal(F.fileTargetOfInput({ kind: "unknown", name: "view_file", input: { Url: "https://a.b/c.png" } }), null);
  // A command run through a harness's own tool, showing one file.
  assert.deepEqual(F.fileTargetOfInput({ kind: "unknown", name: "run_command", input: { CommandLine: "cat build.log", Cwd: "/repo" } }), { path: "/repo/build.log" });
});

test("a command that shows one file, under its cwd", () => {
  const ex = (command, cwd) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) });
  assert.deepEqual(ex("cat src/a.ts", "/repo"), { path: "/repo/src/a.ts" });
  assert.deepEqual(ex("head -n 40 notes.md", "/repo"), { path: "/repo/notes.md" });
  assert.deepEqual(ex("tail -n 200 /var/log/app.log"), { path: "/var/log/app.log" });
  assert.deepEqual(ex("sed -n '1,120p' src/thread/Thread.tsx", "/repo"), { path: "/repo/src/thread/Thread.tsx" });
  assert.deepEqual(ex("nl -ba ../b.ts", "/repo/src"), { path: "/repo/b.ts" });
  assert.deepEqual(ex("bat --line-range 1:40 a.rs"), { path: "a.rs" });
  assert.deepEqual(ex("less 'my notes.md'", "/repo"), { path: "/repo/my notes.md" });
  assert.deepEqual(ex("cd pill/client && cat package.json", "/repo"), { path: "/repo/pill/client/package.json" });
  assert.deepEqual(ex("/bin/cat a.txt", "/w"), { path: "/w/a.txt" });
  // More than one file, a pipe, a glob, a redirect, or not a reader: none.
  // A glob, a substitution, a heredoc, output into a file, a program that shows no file, or an open quote: none.
  for (const c of ["cat *.ts", "cat a > b", "cat a.ts >> out.txt", "grep x a.ts", "cargo test", "cat", "echo $(cat a)", "cat `x`", "cat <<EOF\nhi\nEOF", "cat 'unclosed", "sed -i 's/a/b/' a.ts", "ls src | head"]) assert.equal(ex(c, "/repo"), null, c);
});

test("a command's read as the node names it: pipelines, chains, cd, awk and more, a shell's -c (action_label.rs)", () => {
  const ex = (command, cwd, file) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) }, file ? { file } : null)?.path ?? null;
  // The node's own table (action_label.rs): the first part of a pipeline names the read, what follows only filters.
  assert.equal(ex("cat pill/crates/node/src/lib.rs | grep mod", "/r"), "/r/pill/crates/node/src/lib.rs");
  assert.equal(ex("sed -n '1,80p' pill/crates/node/src/entries.rs", "/r"), "/r/pill/crates/node/src/entries.rs");
  assert.equal(ex("head -n 40 README.md", "/r"), "/r/README.md");
  // Codex's idiom, and the other filters.
  assert.equal(ex("nl -ba src/thread/Thread.tsx | sed -n '1,200p'", "/r"), "/r/src/thread/Thread.tsx");
  assert.equal(ex("cat src/a.ts | head -50", "/r"), "/r/src/a.ts");
  assert.equal(ex("cat a.ts | grep -n 'x|y'", "/r"), "/r/a.ts");
  // Chains: cd moves the folder; the line's own file picks among several reads, else the first.
  assert.equal(ex("cd pill/client && sed -n '1,40p' a.ts && sed -n '1,40p' b.ts", "/r"), "/r/pill/client/a.ts");
  assert.equal(ex("cd pill/client && sed -n '1,40p' a.ts && sed -n '1,40p' b.ts", "/r", "b.ts"), "/r/pill/client/b.ts");
  assert.equal(ex("cd src; cat x.md\ncat y.md", "/r", "y.md"), "/r/src/y.md");
  assert.equal(ex("echo start && cat notes.md", "/r"), "/r/notes.md");
  // stderr, and stdout to nowhere, are no write; wrappers and assignments are looked past.
  assert.equal(ex("cat build.log 2>/dev/null", "/r"), "/r/build.log");
  assert.equal(ex("tail -n 200 app.log 2>&1 | grep ERROR", "/r"), "/r/app.log");
  assert.equal(ex("LC_ALL=C timeout 5 cat a.txt", "/r"), "/r/a.txt");
  // awk's script and its -F/-v/-f values come before the file; more takes none.
  assert.equal(ex("awk -F, '{print $1}' data.csv", "/r"), "/r/data.csv");
  assert.equal(ex("awk -v n=3 'NR<n' log.txt", "/r"), "/r/log.txt");
  assert.equal(ex("more README.md", "/r"), "/r/README.md");
  // Several files: the last, as the node names it.
  assert.equal(ex("cat a.ts b.ts", "/r"), "/r/b.ts");
  // A shell's -c script is read as a command, under the folder it ran in.
  assert.equal(ex("bash -lc 'cd pill && cat Cargo.toml'", "/r"), "/r/pill/Cargo.toml");
  assert.equal(ex(`sh -c "nl -ba x.rs | head"`, "/r"), "/r/x.rs");
  // A quoted glob is a name; a bare one is not.
  assert.equal(ex("cat 'a*.md'", "/r"), "/r/a*.md");
});

test("rare shell shapes: subshells, &>, escaped spaces and $HOME never open a file the line does not name", () => {
  const ex = (command, cwd, file) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) }, file ? { file } : null)?.path ?? null;
  // A subshell's cd moves the folder inside it, and only up to where it closes.
  assert.equal(ex("(cd pill/client && sed -n '1,40p' a.ts)", "/r", "a.ts"), "/r/pill/client/a.ts");
  assert.equal(ex("( cd x && cat a.ts ) && cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("(cd x && cat a.ts | head) && cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("(cd x; (cd y && cat a.ts); cat b.ts)", "/r", "a.ts"), "/r/x/y/a.ts");
  assert.equal(ex("(cd x; (cd y && cat a.ts); cat b.ts)", "/r", "b.ts"), "/r/x/b.ts");
  // A brace group's cd stays; pushd's lasts until popd; env -C moves its own part alone.
  assert.equal(ex("{ cd x; cat a.ts; }", "/r", "a.ts"), "/r/x/a.ts");
  assert.equal(ex("pushd src && cat a.ts && popd && cat b.ts", "/r", "a.ts"), "/r/src/a.ts");
  assert.equal(ex("pushd src && cat a.ts && popd && cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("env -C sub cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("env --chdir=sub cat a.ts && cat b.ts", "/r", "b.ts"), "/r/b.ts");
  // &> and &>> write both streams: cat's then a write (the node says "Wrote"); any other reader still reads its file.
  assert.equal(ex("cat a.ts &> out.log", "/r"), null);
  assert.equal(ex("cat a.ts &>> out.log", "/r"), null);
  assert.equal(ex("cat a.ts >| out.txt", "/r"), null);
  assert.equal(ex("cat a.ts &>/dev/null", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("sed -n '1,5p' a.ts &> out.log && cat b.ts", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("head -n 5 a.ts > /tmp/x && cat /tmp/x", "/r", "a.ts"), "/r/a.ts");
  // A \ keeps what follows it: a space in a name, a quote in one, a glob's star, a > that is no redirect.
  assert.equal(ex("cd my\\ dir && cat a.ts", "/r", "a.ts"), "/r/my dir/a.ts");
  assert.equal(ex("cat my\\ notes.md", "/r"), "/r/my notes.md");
  assert.equal(ex('cat "a\\"b.md"', "/r"), '/r/a"b.md');
  assert.equal(ex("cat a\\*.md", "/r"), "/r/a*.md");
  assert.equal(ex("cat a.ts \\> b.ts", "/r", "b.ts"), "/r/b.ts");
  // $HOME is home and $PWD the folder (bare or in double quotes); in single quotes, as written.
  assert.equal(ex("cat $HOME/notes.md", "/r", "notes.md"), "~/notes.md");
  assert.equal(ex('cat "${HOME}/my notes.md"', "/r"), "~/my notes.md");
  assert.equal(ex("cd $HOME/pill && cat Cargo.toml", "/r", "Cargo.toml"), "~/pill/Cargo.toml");
  assert.equal(ex("cd && cat .zshrc", "/r", ".zshrc"), "~/.zshrc");
  assert.equal(ex("cat $PWD/a.ts", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("cat '$HOME/a.ts'", "/r"), "/r/$HOME/a.ts");
  assert.equal(ex("bash -lc 'cat $HOME/a.md'", "/r", "a.md"), "~/a.md");
  // Any other variable, or cd -, is a folder not known: its read opens nothing, nor any other file in its place.
  assert.equal(ex("cat $REPO/notes.md", "/r", "notes.md"), null);
  assert.equal(ex("cat ${REPO:-.}/notes.md", "/r", "notes.md"), null);
  assert.equal(ex("cd $REPO && cat notes.md", "/r", "notes.md"), null);
  assert.equal(ex("cd - && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("cat $X/a.ts && cat src/a.ts", "/r", "a.ts"), null);
  assert.equal(ex("cd $REPO && cat /etc/hosts", "/r", "hosts"), "/etc/hosts");
  // A file the line names that the command never read: none, never the first or the only read in its place.
  assert.equal(ex("cat a.ts", "/r", "b.ts"), null);
  assert.equal(ex("cat a.ts && cat b.ts", "/r", "c.ts"), null);
  assert.equal(F.fileTargetOfInput({ kind: "applyPatch", patch: "--- a/x.rs\n+++ b/x.rs\n@@\n" }, { file: "y.rs" }), null);
  // A process substitution is no read.
  assert.equal(ex("cat <(sort a.ts)", "/r"), null);
});

test("Step 4: a subshell closed before its redirects or &, an unmatched ), $PWD placed once, pushd and popd turns", () => {
  const ex = (command, cwd, file) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) }, file ? { file } : null)?.path ?? null;
  // P2-1: the subshell closes before its own redirects and a &, so its cd never reaches what follows (cwd given, and "").
  for (const [cwd, want] of [["/r", "/r/README.md"], ["", "README.md"]]) {
    assert.equal(ex("(cd sub && ls) 2>/dev/null; cat README.md", cwd, "README.md"), want, cwd);
    assert.equal(ex("(cd crates/node && cargo check) 2>&1 | tail -3; cat README.md", cwd, "README.md"), want, cwd);
    assert.equal(ex("(cd sub && ls) &; cat README.md", cwd, "README.md"), want, cwd);
    assert.equal(ex("(cd sub && ls) & cat README.md", cwd, "README.md"), want, cwd);
    assert.equal(ex("(cd sub && ls) &>/dev/null; cat README.md", cwd, "README.md"), want, cwd);
  }
  assert.equal(ex("(cd x && ls)>/dev/null; cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("(cd sub && mkdir -p out) >/dev/null 2>&1 && cat x.ts", "/r", "x.ts"), "/r/x.ts");
  assert.equal(ex("(cd sub && mkdir -p out) >/dev/null 2>&1 && cat x.ts", "", "x.ts"), "x.ts");
  assert.equal(ex('sh -c "(cd x && ls) 2>/dev/null; cat a.ts"', "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("(cd x && cat a.ts) 2>/dev/null", "/r", "a.ts"), "/r/x/a.ts");
  // A lone & sends a job to the background: what follows is a command of its own.
  assert.equal(ex("cat a.ts &", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("tail -n 5 a.log 2>&1 &", "/r", "a.log"), "/r/a.log");
  // M1: a subshell opened after a keyword (`{ (`, `then (`) is read as one; a ) this command never opened is a folder not known.
  assert.equal(ex("{ (cd x && cat a.ts); }", "/r", "a.ts"), "/r/x/a.ts");
  assert.equal(ex("{ (cd x && cat a.ts); }; cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("if true; then (cd x && cat a.ts); fi", "/r", "a.ts"), "/r/x/a.ts");
  assert.equal(ex("if true; then (cd x && cat a.ts); fi; cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("cat a.ts) && cat b.ts", "/r", "a.ts"), null);
  assert.equal(ex("cat a.ts) && cat b.ts", "/r", "b.ts"), "/r/b.ts");
  // M2: $PWD is the folder the shell is in, placed once (a call's cwd is often "").
  assert.equal(ex("cat $PWD/a.ts", "", "a.ts"), "a.ts");
  assert.equal(ex("cd sub && cat $PWD/a.ts", "", "a.ts"), "sub/a.ts");
  assert.equal(ex("cd sub && cd $PWD/inner && cat a.ts", "", "a.ts"), "sub/inner/a.ts");
  assert.equal(ex("cd sub && cat $PWD/a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex('cd sub && cat "${PWD}/my notes.md"', "/r"), "/r/sub/my notes.md");
  assert.equal(ex("cd sub && cd $PWD && cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  // P2-A: quotes or more slashes between $PWD and the rest never make it root.
  for (const [cwd, root] of [["/r", "/r/"], ["", ""]]) {
    assert.equal(ex('cat "$PWD"/a.ts', cwd, "a.ts"), `${root}a.ts`, cwd);
    assert.equal(ex('cat "${PWD}"/a.ts', cwd, "a.ts"), `${root}a.ts`, cwd);
    assert.equal(ex('cat $PWD"/a.ts"', cwd, "a.ts"), `${root}a.ts`, cwd);
    assert.equal(ex("cat $PWD//a.ts", cwd, "a.ts"), `${root}a.ts`, cwd);
    assert.equal(ex('cat "$PWD"/tmp/out.txt', cwd, "out.txt"), `${root}tmp/out.txt`, cwd);
    assert.equal(ex('cd "$PWD"/sub && cat a.ts', cwd, "a.ts"), `${root}sub/a.ts`, cwd);
  }
  // ... the shell's, not the folder env -C moves its program to.
  assert.equal(ex("env -C other cat $PWD/a.ts", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("cd $REPO && cat $PWD/a.ts", "/r", "a.ts"), null);
  // M3: pushd's and popd's stack turns go where the command does not say.
  assert.equal(ex("pushd +1 && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd -0 && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd -n x && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && popd +0 && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && popd -n && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && popd && cat a.ts", "/r", "a.ts"), "/r/a.ts");
});

test("residuals: >| is one redirect, a partly quoted redirect, cd .. above a relative folder, a quoted ) after a subshell, a cd on one branch, pushd's turns, a lone &, a folder beside $PWD", () => {
  const ex = (command, cwd, file) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) }, file ? { file } : null)?.path ?? null;
  // M4: `>|` is one redirect, never a pipe: cat's output into a file is a write; what follows is a command of its own.
  assert.equal(ex("cat a.ts >|out.txt", "/r"), null);
  assert.equal(ex("cat a.ts >| out.txt; cat b.ts", "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("head -n 3 a.ts >| out.txt", "/r", "a.ts"), "/r/a.ts");
  // ... and a redirect with no target writes nothing (as the node reads it).
  assert.equal(ex("cat a.ts >|", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("cat a.ts >", "/r", "a.ts"), "/r/a.ts");
  // M5: a redirect is a word that begins unquoted (as the node reads one): `2>"err.log"` is one; `">"x` and `\>x` are not.
  assert.equal(ex('cat a.ts 2>"err.log"', "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("cat a.ts 2>'err.log'", "/r"), "/r/a.ts");
  assert.equal(ex('cat a.ts >"out.txt"', "/r"), null);
  assert.equal(ex('cat a.ts ">"out.txt', "/r", "out.txt"), null);
  // M6: a call with no folder (cwd ""), `cd sub` then `..`, climbs back out of sub, never stays in it.
  assert.equal(ex("cd sub && cd .. && cat a.ts", "", "a.ts"), "a.ts");
  assert.equal(ex("cd sub && cat ../a.ts", "", "a.ts"), "a.ts");
  assert.equal(ex("cd a/b && cd ../.. && cat x.ts", "", "x.ts"), "x.ts");
  assert.equal(ex("cd sub && cat ../../a.ts", "", "a.ts"), "../a.ts");
  assert.equal(L.absoluteIn("sub", "../a.ts"), "a.ts");
  assert.equal(L.absoluteIn("sub", ".."), ".");
  assert.equal(L.absoluteIn("..", "a.ts"), "../a.ts");
  // ... while a root, a home or a drive is never climbed above.
  assert.equal(L.absoluteIn("/r", "../../x.ts"), "/x.ts");
  assert.equal(L.absoluteIn("~/x", "../y.md"), "~/y.md");
  assert.equal(L.absoluteIn("/", "a.ts"), "/a.ts");
  // R1: a `)` in a quoted redirect target is not the subshell's close.
  assert.equal(ex('(cd x && ls) > "out (1).txt"; cat b.ts', "/r", "b.ts"), "/r/b.ts");
  assert.equal(ex("(cd x && ls) 2>'err (2).log'; cat b.ts", "", "b.ts"), "b.ts");
  assert.equal(ex("(cd x && cat 'a (1).ts')", "/r", "a (1).ts"), "/r/x/a (1).ts");
  // R2: a cd on one branch only (then, else, elif, a loop's do, or after ||) leaves the folder not known.
  assert.equal(ex("if [ -d sub ]; then cd sub; else cd other; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -d sub ]; then cd sub; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -d sub ]\nthen\n  cd sub\nfi\ncat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -d a ]; then :; elif cd b; then :; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("for d in a b; do cd $d; done; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("cd sub || cd other; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("test -d sub ||\ncd other; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("true || pushd x; popd; cat a.ts", "/r", "a.ts"), null);
  // ... but a cd that always runs keeps its folder (`cd x || exit`, a branch's own subshell, `if cd x`).
  assert.equal(ex("cd sub || exit 1; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("if true; then (cd x && cat a.ts); fi", "/r", "a.ts"), "/r/x/a.ts");
  assert.equal(ex("true || (cd x && cat a.ts)", "/r", "a.ts"), "/r/x/a.ts");
  assert.equal(ex("if cd sub; then cat a.ts; fi", "/r", "a.ts"), "/r/sub/a.ts");
  // R3: after a stack turn or `pushd -n`, popd comes back to a folder this command does not say, never the stale one.
  assert.equal(ex("pushd -n x && popd && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && pushd +1 && popd && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd -0 && popd && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && pushd lib && popd && cat a.ts", "/r", "a.ts"), "/r/src/a.ts");
  assert.equal(ex("pushd src && pushd -n x && popd && popd && cat a.ts", "/r", "a.ts"), "/r/a.ts");
  // R4: a lone & ends its command, as the node splits it (`|&` is a pipe all the same).
  assert.equal(ex("cat a.ts & cat b/a.ts", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("cat a.ts & cat b/a.ts", "/r", "b/a.ts"), "/r/b/a.ts");
  assert.equal(ex("cat a.ts |& grep x", "/r", "a.ts"), "/r/a.ts");
  // ${PWD} sibling: anything but a / right after $PWD names a folder beside it, not in it: not known.
  for (const cwd of ["/r", ""]) {
    assert.equal(ex("cat ${PWD}-old/notes.md", cwd, "notes.md"), null, cwd);
    assert.equal(ex("cat $PWD.bak/notes.md", cwd, "notes.md"), null, cwd);
    assert.equal(ex('cat "$PWD"-old/notes.md', cwd, "notes.md"), null, cwd);
    assert.equal(ex('cat "${PWD}_v2/notes.md"', cwd, "notes.md"), null, cwd);
    assert.equal(ex("cd ${PWD}-old && cat a.ts", cwd, "a.ts"), null, cwd);
  }
  assert.equal(ex("cat ${PWD}/notes.md", "/r", "notes.md"), "/r/notes.md");
});

test("Step 4: a cd anywhere in a branch's body, a loop's or a case arm's is a folder not known; pushd's turns never grow the stack; no root climbed past, nor home", () => {
  const ex = (command, cwd, file) => F.fileTargetOfInput({ kind: "exec", command, ...(cwd ? { cwd } : {}) }, file ? { file } : null)?.path ?? null;
  // P2-1: Review 1's seven shapes: a cd that is a later command of a body still leaves the folder not known.
  assert.equal(ex("if [ -d sub ]; then echo hi; cd sub; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -d sub ]; then\n  echo found\n  cd sub\nfi\ncat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -f x ]; then\n  cat a.ts\nelse\n  echo none\n  cd other\nfi\ncat b.ts", "/r", "b.ts"), null);
  assert.equal(ex("cd sub || { echo nosub; cd other; }; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("for d in a b; do echo x; cd sub; done; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if [ -f x ]; then (cd a && ls); cd b; fi; cat c.ts", "/r", "c.ts"), null);
  assert.equal(ex("case $x in a) cd foo;; b) cd bar;; esac; cat a.ts", "/r", "a.ts"), null);
  // ... and more of the same: a while body, a nested if, an elif's, a pushd in a body.
  assert.equal(ex("while read l; do echo $l; cd sub; done; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if a; then if b; then echo; cd x; fi; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if a; then :; elif b; then echo; cd x; fi; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("if a; then echo; pushd x; fi; popd; cat a.ts", "/r", "a.ts"), null);
  // The body's own reads, before and after its cd: in order, as the shell runs them when it does.
  assert.equal(ex("if [ -f x ]; then\n  cat a.ts\nelse\n  echo none\nfi", "/r", "a.ts"), "/r/a.ts");
  assert.equal(ex("if [ -f x ]; then (cd a && cat in.ts); cd b; fi", "/r", "in.ts"), "/r/a/in.ts");
  // What always runs keeps its folder: a condition, `cd x || exit`, `|| { echo; exit 1; }`, a block that has closed.
  assert.equal(ex("if cd sub; then cat a.ts; fi", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("cd sub || exit 1; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("cd sub || { echo err; exit 1; }; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("if [ -f x ]; then echo y; fi; cd sub; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("for d in a b; do echo $d; done; cd sub && cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("case $x in a) echo a;; esac; cd sub; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("{ cd x; cat a.ts; }; cat b.ts", "/r", "b.ts"), "/r/x/b.ts");
  // A block opened in a subshell closes with it; one around it stays open.
  assert.equal(ex("(if a; then echo; fi); cd sub; cat a.ts", "/r", "a.ts"), "/r/sub/a.ts");
  assert.equal(ex("if a; then (cd x && cat in.ts); fi; cat b.ts", "/r", "b.ts"), "/r/b.ts");
  // Minor 1: a stack turn or a bare pushd (a swap) never grows the stack: no popd comes back to a stale folder.
  assert.equal(ex("pushd src; pushd +1; popd; popd; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src; pushd; popd; popd; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src; pushd -1; popd; cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("pushd src && pushd -n x && popd && popd && cat a.ts", "/r", "a.ts"), "/r/a.ts");
  // Minor 2: a backslash or UNC root is a root: never climbed out of.
  assert.equal(L.absoluteIn("\\\\server\\share\\dir", "../a.ts"), "\\\\server\\share\\dir/a.ts");
  assert.equal(L.absoluteIn("\\Users\\x", "../a.ts"), "\\Users\\x/a.ts");
  // Minor 3: above home is a folder not known here, in a link and in a command.
  assert.equal(L.absoluteIn("~/x", "../../y.md"), null);
  assert.equal(L.absoluteIn("~", ".."), null);
  assert.equal(L.absoluteIn("~/x", "../y.md"), "~/y.md");
  assert.equal(L.absoluteIn("/r", "../../x.ts"), "/x.ts");
  assert.equal(ex("cd && cd .. && cat a.ts", "/r", "a.ts"), null);
  assert.equal(ex("cd ~/x && cat ../../y.md", "/r", "y.md"), null);
});

test("another server's tools never get a chip: only Pill's own MCP read is placed", () => {
  for (const toolId of ["mcp__fs__read_file", "mcp:filesystem:read_file", "mcp__other__edit", "mcp__dia__view"]) {
    assert.equal(F.fileActionParts({ kind: "action", text: "Read a.ts", state: "done", category: "read", toolId }), null, toolId);
  }
  assert.ok(F.fileActionParts({ kind: "action", text: "Read a.ts", state: "done", category: "read", toolId: "mcp__pill__files_read_from_node" }));
  assert.equal(F.fileTargetOfInput({ kind: "mcp", server: "fs", tool: "read_file", input: { path: "/a.ts" } }), null);
});

test("the machine a file is on: an id as it is, a name by the copy's nodes, a place by its node, else the thread's", () => {
  const nodes = [{ id: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAW", name: "Rowan's MacBook Pro" }, { id: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAX", name: "Studio" }];
  assert.equal(F.resolveActionNode({ node: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAW" }), "nod_01ARZ3NDEKTSV4RRFFQ69G5FAW");
  assert.equal(F.resolveActionNode({ node: "studio" }, { nodes }), "nod_01ARZ3NDEKTSV4RRFFQ69G5FAX");
  assert.equal(F.resolveActionNode({ node: "Rowan's MacBook Pro" }, { nodes }), "nod_01ARZ3NDEKTSV4RRFFQ69G5FAW");
  // A name the copy doesn't hold: as named, for the hub to read.
  assert.equal(F.resolveActionNode({ node: "hub" }, { nodes }), "hub");
  const places = { plc_01M90GF409V5KE71TTKBFF69GW: { id: "plc_01M90GF409V5KE71TTKBFF69GW", node: "nod_01ARZ3NDEKTSV4RRFFQ69G5FAX" } };
  assert.equal(F.resolveActionNode({ place: "plc_01M90GF409V5KE71TTKBFF69GW" }, { place: (id) => places[id] }), "nod_01ARZ3NDEKTSV4RRFFQ69G5FAX");
  assert.equal(F.resolveActionNode({ place: "plc_01M90GF409V5KE71TTKBFF69GZ" }, { place: (id) => places[id] }), null);
  assert.equal(F.resolveActionNode({ place: "plc_x" }, { place: () => { throw new Error("not started"); } }), null);
  assert.equal(F.resolveActionNode({}), null);
  assert.equal(F.resolveActionNode(null), null);
});

test("a line and its call together: the owner's screenshot, row by row", () => {
  const rows = [
    ["Read contact-01.jpg", "read_file", { kind: "readFile", path: "/w/contact-01.jpg" }, "i-image"],
    ["Read score-r2.mp3", "read_file", { kind: "readFile", path: "/w/score-r2.mp3" }, "i-speak"],
    ["Read master.mp3", "files_read_from_node", { kind: "mcp", server: "pill", tool: "files_read_from_node", input: { path: "/w/master.mp3" } }, "i-speak"],
    ["Edited Thread.tsx", "edit_file", { kind: "editFile", path: "/w/src/thread/Thread.tsx" }, "i-edit"],
  ];
  for (const [text, toolId, input, icon] of rows) {
    const p = parts(text, { toolId });
    assert.ok(p, text);
    assert.equal(F.fileKindIcon(p.file, p.kind), icon, text);
    const t = F.fileTargetOfInput(input, p);
    assert.ok(t && t.path.endsWith(p.file), `${text} → ${JSON.stringify(t)}`);
  }
});
