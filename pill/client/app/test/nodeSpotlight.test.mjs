// A Mac's Spotlight (Settings, Places), the parts that need no page: `settings/nodeSpotlightModel.ts`, its bounds and
// the folders too broad to exclude held to the hub's own (`pill/crates/proto/src/spotlight.rs`), and
// `settings/NodeSpotlight.tsx` read as text for what it may say and send. The pages are drawn and measured by
// nodeSpotlight-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(resolve(HERE, "../src", path), "utf8");
const RS = readFileSync(resolve(HERE, "../../../crates/proto/src/spotlight.rs"), "utf8");
const M = await load("settings/nodeSpotlightModel");

const entry = (path, category, state, reason) => ({ path, category, state, ...(reason ? { reason } : {}) });
const REPORT = {
  available: true, enabled: true, settings_rev: 3, managed_count: 6, home: "/Users/sam", checked_at: 1000,
  entries: [
    entry("~/.pill/node", "pill", "excluded_by_pill"),
    entry("~/work/atlas", "project", "excluded_by_pill"),
    entry("/Volumes/Studio/northwind", "project", "skipped", "missing"),
    entry("~/.claude", "ai", "excluded_by_pill"),
    entry("~/.codex", "ai", "already_excluded"),
    entry("~/Code", "code", "excluded_by_pill"),
    entry("~/Developer", "code", "kept_indexed"),
    entry("~/Exports", "custom", "excluded_by_pill"),
    entry("~/Code/out", "custom", "covered", "~/Code"),
  ],
};
const SET = { enabled: true, extra_paths: ["~/Exports", "~/Code/out"], keep_indexed_paths: ["~/Developer"], rev: 3 };
const at = (set = SET, report = REPORT) => {
  const [s, r] = [M.settingsOf(set), M.reportOf(report)];
  return { s, r, rows: M.rowsOf(s, r) };
};
const row = (rows, path) => rows.find((r) => r.path === path);
const brief = (r) => r && [r.mark, r.excluded, r.words, r.fault, r.line];

test("settings and a report are read whole whatever is left out, and an entry of a kind not known is left out", () => {
  for (const none of [undefined, null, "", 0]) assert.equal(M.reportOf(none), null);
  assert.deepEqual(M.settingsOf(undefined), { enabled: false, extra: [], keep: [], rev: 0 });
  const bare = M.reportOf({ available: true });
  assert.deepEqual([bare.available, bare.unavailable, bare.entries, bare.checkedAt, bare.error], [true, "", [], 0, ""]);
  const odd = M.reportOf({ available: true, managed_count: NaN, entries: [null, entry("~/a", "code", "melted"), entry("~/b", "cloud", "skipped"), entry("", "code", "skipped"), entry("~/c", "code", "excluded_by_pill")] });
  assert.deepEqual([odd.managed, odd.entries.map((e) => e.path)], [0, ["~/c"]]);
  assert.equal(M.reportOf({ unavailable_reason: "needs_update" }).unavailable, "Needs a newer Pill");
  assert.equal(M.reportOf({ unavailable_reason: "not_supported" }).unavailable, "Not supported on this macOS");
  assert.equal(M.reportOf({ unavailable_reason: "later" }).unavailable, "Not supported on this macOS", "a reason not known is still no");
});

test("a reason macOS gave is said in plain words, or not at all; the words a row goes by are read as they are", () => {
  const reasons = (list) => M.reportOf({ available: true, entries: list }).entries.map((e) => e.reason);
  assert.deepEqual(reasons([entry("~/a", "code", "error", "No permission to read it"), entry("~/b", "code", "still_excluded", "macOS refused the change")]), ["No permission to read it", "macOS refused the change"]);
  assert.deepEqual(reasons([entry("~/a", "code", "error", "macOS refused the change (error -36)"), entry("~/b", "code", "still_excluded", "It could not be looked at: Permission denied (os error 13)")]), ["", ""], "no number, and no line in its place");
  assert.deepEqual(reasons([entry("~/a", "project", "skipped", "missing"), entry("~/b", "custom", "covered", "~/Code")]), ["missing", "~/Code"]);
});

test("the rows: the groups in their one order, by path in each, each state said as it is", () => {
  const { rows } = at();
  assert.deepEqual(rows.map((r) => r.path), ["/Volumes/Studio/northwind", "~/work/atlas", "~/Code", "~/Developer", "~/.claude", "~/.codex", "~/Code/out", "~/Exports", "~/.pill/node"]);
  assert.deepEqual(brief(row(rows, "~/Code")), ["true", true, "", false, ""]);
  assert.deepEqual(brief(row(rows, "~/Developer")), ["false", false, "Kept indexed", false, ""]);
  assert.deepEqual(brief(row(rows, "~/.codex")), ["true", true, "Already excluded", false, ""]);
  assert.ok(!row(rows, "~/.codex").press && row(rows, "~/.codex").quiet, "macOS's own: no control");
  assert.deepEqual(brief(row(rows, "/Volumes/Studio/northwind")), ["false", false, "Not found", false, ""]);
  assert.deepEqual(brief(row(rows, "~/Code/out")), ["true", false, "", false, "In ~/Code"]);
  assert.deepEqual(row(rows, "~/Code").press, { add_keep_indexed: ["~/Code"] });
  assert.deepEqual(row(rows, "~/Developer").press, { remove_keep_indexed: ["~/Developer"] });
  assert.deepEqual([row(rows, "~/Exports").press, row(rows, "~/Exports").remove], [undefined, { remove_extra_paths: ["~/Exports"] }]);
  assert.deepEqual(M.rowsOf(M.settingsOf({ ...SET, enabled: false }), M.reportOf(REPORT)), [], "off, there is no list");
  // Quiet where a folder is not excluded, for a reason that is nobody's fault, in every group; one inside another is excluded.
  const added = at({ ...SET, extra_paths: ["~/Exports", "~/Code/out", "~/gone", "~/Pictures", "~/way", "~/no"] }, { ...REPORT, entries: [...REPORT.entries, entry("~/gone", "custom", "skipped", "missing"), entry("~/Pictures", "custom", "skipped", "protected"), entry("~/way", "custom", "skipped", "link"), entry("~/no", "custom", "error", "It could not be read"), entry("~/stuck", "custom", "still_excluded", "macOS refused the change")] }).rows;
  assert.deepEqual(added.filter((r) => r.dim).map((r) => r.path), ["/Volumes/Studio/northwind", "~/Developer", "~/gone", "~/Pictures", "~/way"]);
});

test("a project's folder that cannot be excluded, and one added, each say why", () => {
  for (const [reason, words] of [["missing", "Not found"], ["link", "Symlink"], ["protected", "Too broad"]]) {
    const { rows } = at({ ...SET, extra_paths: ["~/x"] }, { ...REPORT, entries: [entry("~/p", "project", "skipped", reason), entry("~/x", "custom", "skipped", reason)] });
    assert.deepEqual([row(rows, "~/p").words, row(rows, "~/p").fault, row(rows, "~/p").press], [words, false, undefined]);
    assert.deepEqual([row(rows, "~/x").words, row(rows, "~/x").fault, !!row(rows, "~/x").remove], [words, false, true], "red is for what macOS refused");
    assert.equal(M.summed(rows).failed, 0);
  }
  const failed = at({ ...SET, extra_paths: ["~/x"] }, { ...REPORT, entries: [entry("~/Code", "code", "error", "macOS refused the change"), entry("~/x", "custom", "error", "No permission to read it")] }).rows;
  assert.deepEqual(brief(row(failed, "~/Code")), ["mixed", false, "Not excluded", true, "macOS refused the change"]);
  assert.deepEqual(row(failed, "~/Code").press, { add_keep_indexed: ["~/Code"] });
  assert.deepEqual(brief(row(failed, "~/x")), ["mixed", false, "Not excluded", true, "No permission to read it"]);
  assert.equal(M.summed(failed).failed, 2);
});

test("a press shows at once and moves no row; one kept that macOS would not give back is not said to be back", () => {
  const { s, r, rows } = at();
  const pressed = M.rowsOf(M.changed(s, row(rows, "~/Code").press), r);
  assert.deepEqual(pressed.map((x) => x.path), rows.map((x) => x.path));
  assert.deepEqual(brief(row(pressed, "~/Code")), ["false", false, "Kept indexed", false, ""]);
  const back = M.rowsOf(M.changed(M.changed(s, row(rows, "~/Code").press), { remove_keep_indexed: ["~/Code"] }), r);
  assert.deepEqual(back, rows);
  assert.ok(M.pending(M.changed(s, { enabled: false }), r) && !M.pending(s, r), "a press is on its way from the moment it is made");

  // One macOS would not exclude, and then kept indexed: it is where it was asked to be.
  const never = at({ ...SET, keep_indexed_paths: ["~/Code"], extra_paths: [] }, { ...REPORT, entries: [entry("~/Code", "code", "error", "macOS refused the change")] });
  assert.deepEqual(brief(never.rows[0]), ["false", false, "Kept indexed", false, ""]);
});

test("whatever macOS would not give back is still excluded, and says so: kept, removed, or no longer in a project", () => {
  const why = "macOS refused the change";
  const set = { ...SET, extra_paths: [], keep_indexed_paths: ["~/Code"] };
  const report = { ...REPORT, entries: [entry("~/work/old", "project", "still_excluded", why), entry("~/Code", "code", "still_excluded", why), entry("~/Exports", "custom", "still_excluded", why), entry("~/.claude", "ai", "excluded_by_pill")] };
  const { s, r, rows } = at(set, report);
  for (const path of ["~/work/old", "~/Code", "~/Exports"]) assert.deepEqual(brief(row(rows, path)), ["mixed", false, "Still excluded", true, why], path);
  assert.deepEqual(M.summed(rows), { excluded: 1, failed: 3, facts: ["1 AI"] });
  assert.deepEqual(["~/work/old", "~/Exports"].map((p) => [row(rows, p).press, row(rows, p).remove]), [[undefined, undefined], [undefined, undefined]], "nothing left to choose");
  // The unchecked one is checked again: excluded at once, and no other row says anything new.
  const press = row(rows, "~/Code").press;
  assert.deepEqual(press, { remove_keep_indexed: ["~/Code"] });
  const back = M.rowsOf(M.changed(s, press), r, new Set(["~/Code"]));
  assert.deepEqual(brief(row(back, "~/Code")), ["true", true, "", false, ""]);
  assert.deepEqual(back.filter((x) => x.path !== "~/Code"), rows.filter((x) => x.path !== "~/Code"));
  // Another folder pressed meanwhile changes none of them: they are still excluded, whatever is on its way.
  const other = M.rowsOf(M.changed(s, { add_keep_indexed: ["~/.claude"] }), r);
  for (const path of ["~/work/old", "~/Code", "~/Exports"]) assert.deepEqual(row(other, path), row(rows, path), path);
  // The removed one is added again: the same.
  const added = M.rowsOf(M.changed(s, { add_extra_paths: ["~/Exports"] }), r);
  assert.deepEqual(brief(row(added, "~/Exports")), ["true", true, "", false, ""]);
  // Removed and not looked at since, it is gone: nothing was refused.
  assert.equal(row(at({ ...SET, extra_paths: [] }, REPORT).rows, "~/Exports"), undefined);
});

test("within a group, capitals and small letters together, one spelled two ways as written", () => {
  const { rows } = at({ ...SET, extra_paths: [], keep_indexed_paths: [] }, { ...REPORT, entries: ["~/src", "~/Repos", "~/git", "~/Developer", "~/Code", "~/code"].map((p) => entry(p, "code", "excluded_by_pill")) });
  assert.deepEqual(rows.map((r) => r.path), ["~/Code", "~/code", "~/Developer", "~/git", "~/Repos", "~/src"]);
});

test("one added shows before the Mac has looked, inside a folder that is out already too; one removed is gone", () => {
  const { s, r } = at();
  const added = M.rowsOf(M.changed(M.changed(s, { add_extra_paths: ["~/new"] }), { add_extra_paths: ["~/Code/deep"] }), r);
  assert.deepEqual(brief(row(added, "~/new")), ["true", true, "", false, ""]);
  assert.deepEqual(brief(row(added, "~/Code/deep")), ["true", false, "", false, "In ~/Code"]);
  assert.equal(row(M.rowsOf(M.changed(s, { remove_extra_paths: ["~/Exports"] }), r), "~/Exports"), undefined);
  // Added where the Mac finds it too: its own row, once, excluded again.
  const again = M.rowsOf(M.changed(s, { add_extra_paths: ["~/Developer"] }), r).filter((x) => x.path === "~/Developer");
  assert.deepEqual(again.map((x) => [x.group, x.mark]), [["code", "true"]]);
  // Kept in full by the hub, said from home by the Mac: one row, removed by the hub's own spelling.
  const full = at({ ...SET, extra_paths: ["/Users/sam/Exports"] }).rows.filter((x) => x.group === "custom");
  assert.deepEqual(full.map((x) => [x.path, x.remove]), [["~/Exports", { remove_extra_paths: ["/Users/sam/Exports"] }]]);
});

test("every count is of the rows drawn, none of them 0", () => {
  const { rows } = at();
  assert.deepEqual(M.summed(rows), { excluded: 6, failed: 0, facts: ["1 project", "1 code", "2 AI", "1 added", "1 Pill", "1 kept indexed"] });
  assert.equal(M.summed(rows).excluded, rows.filter((r) => r.excluded).length);
  const kept = at({ ...SET, extra_paths: [], keep_indexed_paths: ["~/Code", "~/.claude"] }, { ...REPORT, entries: [entry("~/Code", "code", "kept_indexed"), entry("~/.claude", "ai", "kept_indexed")] }).rows;
  assert.deepEqual(M.summed(kept), { excluded: 0, failed: 0, facts: ["2 kept indexed"] });
});

test("the folded row: checking, not checked, none found, or how many", () => {
  const fold = (set, report, online = true) => {
    const { s, r, rows } = at(set, report);
    return M.foldOf(s, r, rows, online);
  };
  const on = { enabled: true, rev: 1 };
  const off = { available: true, enabled: false, settings_rev: 0, checked_at: 5 };
  assert.deepEqual(fold(on, null), { value: "Checking", opens: false });
  assert.deepEqual(fold(on, off), { value: "Checking", opens: false }, "looked at while it was off is not looked at");
  assert.deepEqual(fold(on, null, false), { value: "Not checked yet", opens: false });
  assert.deepEqual(fold({ ...on, extra_paths: ["~/x"] }, null, false), { value: "Not checked yet", opens: true }, "one added while it is away is there to be seen");
  assert.deepEqual(fold(on, { ...REPORT, settings_rev: 1, entries: [] }), { value: "None found", opens: false });
  assert.deepEqual(fold(on, { ...REPORT, settings_rev: 1, entries: [], last_error: "x" }), { value: "Not checked yet", opens: false }, "a look that failed found nothing out");
  assert.deepEqual(fold(SET, REPORT), { value: "6 excluded", opens: true });
});

test("a typed folder: put in one form, or what is wrong with it in the sheet's own words", () => {
  const { s, rows } = at();
  const say = (text, set = s) => M.typed(text, set, rows, "/Users/sam");
  for (const [text, path] of [["~/new", "~/new"], [" ~/a//b/./c/ ", "~/a/b/c"], ["/Users/sam/new", "~/new"], ["/Volumes/Studio/x", "/Volumes/Studio/x"], ["~/Developer", "~/Developer"], ["~/..b", "~/..b"]]) assert.deepEqual(say(text), { path, fault: "" }, text);
  for (const [text, fault] of [
    ["", "Enter a folder."], ["  ", "Enter a folder."], ["Code", "Start with / or ~/."], ["~sam/x", "Start with / or ~/."], ["~/a/../b", "No .. in the path."],
    ["~/Code", "Already in the list."], ["/Users/sam/Exports", "Already in the list."], ["~/.codex", "Already in the list."],
    ["~", "Too broad. Pick a folder inside it."], ["~/", "Too broad. Pick a folder inside it."], ["/", "Too broad. Pick a folder inside it."], ["~/Documents", "Too broad. Pick a folder inside it."], ["/Users/sam", "Too broad. Pick a folder inside it."], ["/Volumes/Studio/", "Too broad. Pick a folder inside it."],
    ["~/a\tb", "No hidden characters in the path."], [`~/${"a".repeat(1023)}`, "That path is too long."], [`~/${"\u00fc".repeat(512)}`, "That path is too long."],
  ]) assert.equal(say(text).fault, fault, J(text));
  assert.equal(say(`~/${"\u00fc".repeat(511)}`).fault, "", "by bytes, as the hub counts them");
  const full = { ...s, extra: Array.from({ length: 64 }, (_, i) => `~/w/${i}`) };
  assert.equal(say("~/one-more", full).fault, "At most 64 folders.");
});
const J = JSON.stringify;

test("the hub's own bounds and protected folders, and the same answers to the same paths", () => {
  const list = (name) => JSON.parse(`[${new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`).exec(RS)[1].replace(/,\s*$/, "")}]`);
  assert.deepEqual(M.HOME_PROTECTED, list("HOME_PROTECTED"));
  assert.deepEqual(M.ROOTS_PROTECTED, list("ROOTS_PROTECTED"));
  assert.equal(M.MOST_FOLDERS, Number(/MAX_EXTRA_PATHS: usize = (\d+)/.exec(RS)[1]));
  assert.equal(M.MOST_PATH_BYTES, Number(/MAX_PATH_BYTES: usize = (\d+)/.exec(RS)[1]));
  // The paths the hub's own test names, each side of the line.
  const body = RS.slice(RS.indexOf("fn a_persons_own_folders_and_whole_disks_are_too_broad"));
  const [broad, fine] = [...body.matchAll(/for path in \[([^\]]*)\]/g)].slice(0, 2).map((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((q) => q[1]));
  assert.ok(broad.length > 20 && fine.length > 6);
  for (const path of broad) assert.ok(M.tooBroad(path), path);
  for (const path of fine) assert.ok(!M.tooBroad(path), path);
});

test("the section says none of the machinery's words, draws every path as code, and sends its two commands alone", () => {
  const tsx = source("settings/NodeSpotlight.tsx");
  const drawn = tsx.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$|\/\/ .*$/gm, "");
  assert.doesNotMatch(drawn, /reconcil|ledger|"[^"\n]*\bmanaged\b[^"\n]*"|_MD[A-Z]|CoreServices|\u00b7/);
  assert.match(tsx, /<code class="nsp-p" dir="ltr"/);
  assert.deepEqual([...new Set(drawn.match(/"node\.[a-z_]+"/g))].sort(), ['"node.spotlight_configure"', '"node.spotlight_refresh"']);
  // What came of a press is read of that press alone: two may be out at once.
  assert.match(tsx, /own\.run\("node\.spotlight_configure"/);
  assert.doesNotMatch(tsx, /own\.(rev|why|act)\(/);
  // Settings search leads to the Places page by its name, where the hub offers it.
  assert.match(source("settings/Places.tsx"), /hasFeature\("spotlight_exclusions_ui"\) \? \[\{ words: "spotlight [^"]*", name: "Spotlight", path: \[\] \}\]/);
  const css = source("settings/node-spotlight.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|box-shadow|border:|outline/i, "tokens alone: no colour, line or shadow of its own");
});
