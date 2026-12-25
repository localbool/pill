// A machine's Storage and Disk cleanup (Settings, Places), the parts that need no page: `settings/nodeStorageModel.ts`,
// its bounds held to the hub's own (`pill/crates/proto/src/storage.rs`), and `settings/NodeStorage.tsx` and its sheet
// read as text for the ledger's rules. The pages themselves are drawn and measured by nodeStorage-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(resolve(HERE, "../src", path), "utf8");
const RS = readFileSync(resolve(HERE, "../../../crates/proto/src/storage.rs"), "utf8");
const M = await load("settings/nodeStorageModel");

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const REPORT = {
  measured_at: 1000, automatic_enabled: true, total_bytes: 20 * GB, reclaimable_bytes: 3 * GB, disk_free_bytes: 200 * GB, disk_total_bytes: 1000 * GB,
  threads_bytes: 2 * GB, thread_dirs: 12, worktrees_bytes: 6 * GB, worktrees: 4, engine_bytes: GB, database_bytes: GB, other_bytes: 2 * GB,
  harnesses: [
    { harness: "codex", bytes: 2 * GB, sessions: 40, cap_bytes: 4 * GB, over_cap_bytes: 0 },
    { harness: "pi", bytes: 0, sessions: 0, cap_bytes: 4 * GB, over_cap_bytes: 0 },
    { harness: "claude-code", bytes: 6 * GB, sessions: 1204, cap_bytes: 4 * GB, over_cap_bytes: 2 * GB },
  ],
  last_sweep: { at: 900, dry_run: false, bytes_freed: 1.4 * GB, errors: 0 }, last_error: null,
};
const limit = (field) => M.LIMITS.find((l) => l.field === field);

test("a report: none until the machine has said one, and read whole whatever is left out or is no number", () => {
  for (const none of [undefined, null, "", 0]) assert.equal(M.reportOf(none), null);
  const bare = M.reportOf({});
  assert.deepEqual([bare.total, bare.threads, bare.harnesses, bare.sweep, bare.error, bare.automatic], [0, 0, [], null, "", true]);
  const odd = M.reportOf({ total_bytes: NaN, other_bytes: -5, engine_bytes: "9", harnesses: [null, { harness: "codex", bytes: Infinity, sessions: 1 }] });
  assert.deepEqual([odd.total, odd.other, odd.engine], [0, 0, 0]);
  assert.deepEqual(odd.harnesses.map((h) => [h.id, h.bytes]), [["codex", 0]]);
  const r = M.reportOf(REPORT);
  assert.equal(r.threads, 8 * GB, "the threads' folders and their worktrees");
  assert.deepEqual(r.harnesses.map((h) => [h.name, h.over]), [["Claude Code", 2 * GB], ["Codex", 0]], "the largest first, an empty one left out");
  assert.equal(M.reportOf({ ...REPORT, last_error: " 3 could not be removed " }).error, "3 could not be removed");
});

test("the bar's parts: in one order, their shares a whole; nothing held is no share, never NaN", () => {
  const parts = M.partsOf(M.reportOf(REPORT));
  assert.deepEqual(parts.map((p) => [p.name, p.bytes / GB]), [["Threads & worktrees", 8], ["Harness sessions", 8], ["Engine & database", 2], ["Other", 2]]);
  assert.ok(Math.abs(parts.reduce((a, p) => a + p.percent, 0) - 100) < 1e-9);
  assert.deepEqual(M.partsOf(M.reportOf({})).map((p) => p.percent), [0, 0, 0, 0]);
});

test("the cap said once for every harness, none where there is none, each its own only where they differ", () => {
  const caps = (...of) => M.sharedCap(of.map((cap) => ({ id: "x", name: "X", bytes: 1, sessions: 1, cap, over: 0 })));
  assert.equal(M.sharedCap(M.reportOf(REPORT).harnesses), 4 * GB);
  assert.deepEqual([caps(), caps(0, 0), caps(GB), caps(GB, 2 * GB), caps(0, GB)], [0, 0, GB, null, null]);
});

test("the cap set here holds at once, over a report measured under another; Machine default is the report's own", () => {
  const r = M.reportOf(REPORT);
  const by = (mb) => M.effectiveHarnesses(r.harnesses, mb === undefined ? {} : M.retentionOf({ harness_max_mb: mb }));
  const said = (mb) => by(mb).map((h) => [h.id, h.cap / GB, h.over / GB]);
  assert.deepEqual(said(undefined), [["claude-code", 4, 2], ["codex", 4, 0]], "nothing set: as the machine said");
  assert.deepEqual(said(16 * 1024), [["claude-code", 16, 0], ["codex", 16, 0]], "raised: nothing is over it");
  assert.deepEqual(said(1024), [["claude-code", 1, 5], ["codex", 1, 1]], "lowered: over by what it holds past it");
  assert.deepEqual(said(6 * 1024), [["claude-code", 6, 0], ["codex", 6, 0]], "at it is within it");
  assert.deepEqual(said(0), [["claude-code", 0, 0], ["codex", 0, 0]], "No cap");
  assert.equal(M.sharedCap(by(16 * 1024)), 16 * GB);
  assert.equal(M.sharedCap(by(0)), 0);
  // A report whose harnesses were held to different caps is held to the one set here.
  const mixed = [{ ...r.harnesses[0], cap: GB }, { ...r.harnesses[1], cap: 0 }];
  assert.equal(M.sharedCap(mixed), null);
  assert.equal(M.sharedCap(M.effectiveHarnesses(mixed, { harness_max_mb: 8192 })), 8 * GB);
  assert.deepEqual(r.harnesses.map((h) => h.cap / GB), [4, 4], "the report itself is left as it was");
  assert.deepEqual(M.effectiveHarnesses([], { harness_max_mb: 0 }), []);
});

test("sizes in steps of 1024, so a cap reads as it was set; each rounded to one unit", () => {
  const said = [[0, "0 B"], [812, "812 B"], [1023, "1023 B"], [1024, "1 KB"], [340 * MB, "340 MB"], [1023.7 * MB, "1 GB"], [1.44 * GB, "1.4 GB"], [4096 * MB, "4 GB"], [9.96 * GB, "10 GB"], [226 * GB, "226 GB"], [1863 * GB, "1.8 TB"], [5000 * 1024 * GB, "5000 TB"], [NaN, "0 B"], [-1, "0 B"]];
  for (const [bytes, want] of said) assert.equal(M.sizeSaid(bytes), want, String(bytes));
  assert.equal(M.counted(1, "worktree"), "1 worktree");
  assert.equal(M.counted(0, "folder"), "0 folders");
  assert.equal(M.counted(1204, "session"), "1,204 sessions");
});

test("a sweep: cleaned, only tried, or nothing to free", () => {
  assert.equal(M.sweepSaid({ at: 1, dryRun: false, bytes: 1.4 * GB }), "Cleaned 1.4 GB");
  assert.equal(M.sweepSaid({ at: 1, dryRun: true, bytes: 1.4 * GB }), "Dry run 1.4 GB");
  for (const dryRun of [true, false]) assert.equal(M.sweepSaid({ at: 1, dryRun, bytes: 0 }), "Nothing to free");
});

test("a harness this client has no name for reads as words", () => {
  for (const [id, want] of [["antigravity", "Antigravity"], ["claude-code", "Claude Code"], ["codex-security", "Codex Security"], ["pi", "Pi"], ["some_new-harness", "Some new harness"], ["", "Unknown"]]) assert.equal(M.harnessLabel(id), want);
});

test("a press is answered by a later report alone: a fresh look by a later measure, a cleanup by a later sweep", () => {
  const was = M.reportOf(REPORT);
  const from = M.markOf(was);
  assert.equal(M.answered("refresh", from, was), false);
  assert.equal(M.answered("cleanup", from, was), false);
  const measured = M.reportOf({ ...REPORT, measured_at: 1001 });
  assert.equal(M.answered("refresh", from, measured), true);
  assert.equal(M.answered("cleanup", from, measured), false, "a look while it cleans is no cleanup");
  assert.equal(M.answered("cleanup", from, M.reportOf({ ...REPORT, measured_at: 1002, last_sweep: { at: 1002, bytes_freed: 0 } })), true);
  // A dry run's summary gives way to the sweep before it when the machine says its report again: older, so no answer.
  assert.equal(M.answered("cleanup", from, M.reportOf({ ...REPORT, last_sweep: { at: 500 } })), false);
  // An agent's dry run while a cleanup is out took nothing: the wait goes on, until the cleanup's own sweep.
  const tried = M.reportOf({ ...REPORT, measured_at: 1003, last_sweep: { at: 1003, dry_run: true, bytes_freed: 2 * GB } });
  assert.equal(M.answered("cleanup", from, tried), false, "a dry run is no cleanup");
  assert.equal(M.answered("refresh", from, tried), true, "but its measure is a fresh one");
  const swept = M.reportOf({ ...REPORT, measured_at: 1004, last_sweep: { at: 1004, dry_run: false, bytes_freed: GB } });
  assert.equal(M.answered("cleanup", from, swept), true);
  assert.equal(M.answered("cleanup", M.markOf(tried), swept), true, "asked with a dry run the last one said");
  assert.equal(M.answered("refresh", M.markOf(null), was), true, "its first report");
  assert.equal(M.answered("refresh", from, null), false);
});

test("a machine's own words for what went wrong say machine, never node; a path or a program is left as written", () => {
  for (const [said, want] of [
    ["The node's folder could not be measured: task 12 was cancelled", "The machine's folder could not be measured: task 12 was cancelled"],
    ["the node's folder could not be measured", "the machine's folder could not be measured"],
    ["Node stopped. Two nodes left", "Machine stopped. Two machines left"],
    ["3 could not be removed: tried again next sweep", "3 could not be removed: tried again next sweep"],
    ["~/node/x and node_modules in /srv/node by node.js, nodejs and pill-node", "~/node/x and node_modules in /srv/node by node.js, nodejs and pill-node"],
    ["", ""],
  ]) assert.equal(M.machineWords(said), want);
  const page = source("settings/NodeStorage.tsx");
  assert.match(page, /machineWords\(plainWords\(r\(\)\.error, /, "the page says its error through it");
  // The machine's sentence this is for, as it is written there.
  assert.match(readFileSync(resolve(HERE, "../../../crates/node/src/retention.rs"), "utf8"), /note_error\(format!\("the node's folder could not be measured/);
});

test("Run cleanup and Refresh go out on an open line alone: refused in place before anything is sent or waited on", () => {
  const page = source("settings/NodeStorage.tsx");
  const ask = /const ask = \(asked: Asked\)[^\n]*=> \{\n([\s\S]*?)\n  \};/.exec(page)?.[1] ?? "";
  assert.match(ask, /^\s*if \(!lineUp\(\)\) return void live\.setWhy\(NO_LINE\);\n/, "the first thing asked, and no promise to wait on");
  assert.equal((page.match(/ASKS\[/g) ?? []).length, 1, "sent from there alone");
  assert.equal((ask.match(/ASKS\[/g) ?? []).length, 1);
  assert.doesNotMatch(page, /"node\.(?:gc_run|storage_refresh)"/);
});

test("Automatic cleanup: the member's setting, else what the machine said (its environment may have it off), else on", () => {
  const off = M.reportOf({ ...REPORT, automatic_enabled: false });
  assert.equal(M.automaticOn({}, off), false);
  assert.equal(M.automaticOn({ enabled: true }, off), true);
  assert.equal(M.automaticOn({ enabled: false }, M.reportOf(REPORT)), false);
  assert.equal(M.automaticOn({}, null), true);
});

test("every setting the hub keeps has its row, and every value offered is one the hub takes", () => {
  const fields = [.../RETENTION_FIELDS: \[&str; 7\] = \[([^\]]*)\]/.exec(RS)[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(["enabled", ...M.LIMITS.map((l) => l.field)].sort(), [...fields].sort());
  const bound = (name) => Number(new RegExp(`pub const ${name}: u64 = ([\\d_]+);`).exec(RS)[1].replaceAll("_", ""));
  for (const { field, offered } of M.LIMITS) {
    const [least, most] = field === "harness_max_mb" ? [bound("HARNESS_MAX_MB_MIN"), bound("HARNESS_MAX_MB_MAX")] : [bound(field.startsWith("open_") ? "OPEN_KEEP_HOURS_MIN" : "ARCHIVED_KEEP_HOURS_MIN"), bound("KEEP_HOURS_MAX")];
    for (const v of offered) assert.ok(v >= least && v <= most, `${field} ${v}`);
  }
});

test("the limits in three groups, each together in the order they are drawn", () => {
  const groups = M.LIMITS.map((l) => l.group);
  assert.deepEqual([...new Set(groups)], ["size", "idle", "archived"]);
  assert.deepEqual(groups, [...groups].sort((a, b) => ["size", "idle", "archived"].indexOf(a) - ["size", "idle", "archived"].indexOf(b)));
  for (const { group, field, name } of M.LIMITS) if (group !== "size") assert.ok(name.toLowerCase().startsWith(group) && (group === "idle") === field.startsWith("open_"), field);
  const page = source("settings/NodeStorage.tsx");
  for (const group of new Set(groups)) assert.ok(page.includes(`{limits("${group}")}`), group);
});

test("a limit's choices: the machine's own, the values, none; one saved elsewhere is kept among them in order", () => {
  const names = (field, saved) => M.limitOptions(limit(field), saved).map((o) => o.name);
  assert.deepEqual(names("harness_max_mb"), ["Machine default", "1 GB", "2 GB", "4 GB", "8 GB", "16 GB", "32 GB", "No cap"]);
  assert.deepEqual(names("open_worktree_keep_hours", 0), ["Machine default", "1 day", "3 days", "7 days", "14 days", "30 days", "Off"]);
  assert.deepEqual(names("open_session_keep_hours", 168), ["Machine default", "7 days", "14 days", "30 days", "90 days", "Off"]);
  assert.deepEqual(names("open_worktree_keep_hours", 36), ["Machine default", "1 day", "36 hours", "3 days", "7 days", "14 days", "30 days", "Off"]);
  assert.deepEqual(names("harness_max_mb", 512).slice(0, 3), ["Machine default", "512 MB", "1 GB"]);
  assert.ok(names("harness_max_mb", 6000).includes("5.86 GB"));
  // Whatever is saved, the row's choice is one of its options.
  for (const l of M.LIMITS) for (const saved of [undefined, 0, 1, 25, 8760, ...l.offered]) assert.ok(M.limitOptions(l, saved).some((o) => o.value === M.limitValue(saved)), `${l.field} ${saved}`);
});

test("what a choice sends: the value, 0 for none, or the field given back to the machine", () => {
  assert.deepEqual(M.limitArgs("harness_max_mb", "8192"), { harness_max_mb: 8192 });
  assert.deepEqual(M.limitArgs("open_session_keep_hours", "0"), { open_session_keep_hours: 0 });
  assert.deepEqual(M.limitArgs("thread_dir_keep_hours", M.OWN), { clear: ["thread_dir_keep_hours"] });
  assert.equal(M.isSet(M.retentionOf({})), false);
  assert.equal(M.isSet(M.retentionOf({ harness_max_mb: null, unknown: 3 })), false);
  assert.equal(M.isSet(M.retentionOf({ enabled: false })), true);
  assert.deepEqual(M.retentionOf({ harness_max_mb: 0, thread_dir_keep_hours: 24 }), { harness_max_mb: 0, thread_dir_keep_hours: 24 });
});

test("the ledger's rules: no card, table, mid-dot or \"node\" on screen; no line, shadow or square corner in its sheet", () => {
  const code = (path) => source(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
  const page = code("settings/NodeStorage.tsx");
  assert.doesNotMatch(page, /<table|<LTable|class="sec[\s"]/);
  for (const text of [page, code("settings/nodeStorageModel.ts")]) {
    assert.doesNotMatch(text, /\u00b7|&middot;/);
    assert.doesNotMatch(text, /"[^"]*\bNodes? [^"]*"|>[^<{]*\bnodes?\b[^<{]*</i, "a machine, never a node (the locked glossary)");
  }
  const css = source("settings/node-storage.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /box-shadow|outline|border(?!-radius|-top: 0)/);
  for (const [, radius] of css.matchAll(/border-radius:\s*([^;]+);/g)) assert.equal(radius, "var(--u-r-pill)");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgb/i, "the design's own colours alone");
});
