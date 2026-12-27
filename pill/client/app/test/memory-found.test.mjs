// Past sessions found on the machines, as the setup guide's Memory step and Settings, Memory list them
// (src/memory/found.ts): the rows, what each says and sends, and how it stands by the sources there are.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAUDE, CODEX, NODE, OPENCODE, folder, machine } from "./memory-layer.mjs";
import { load } from "./ts.mjs";

const F = await load("memory/found", { "@pill/sync": "const rateFor = () => null, valueOf = () => ({});" });
const RECORD = ["claude-code", "codex", "antigravity", "opencode", "pi"].map((name) => ({ name, state: "available" }));
const rows = (machines, more = {}) => F.foundRows(machines, RECORD, { extra: true, ...more });
const source = (path, more = {}) => ({ node: NODE.studio, path, format: { kind: "harness", harness: "codex" }, state: { kind: "ready" }, ...more });
const said = (list, more = { machine: false }) => list.map((r) => [r.name, F.lineOf(r, more).join(" · ")]);

const ORCA = folder("~/.config/orca/codex-runtime-home/home/sessions", 38, { via: "Orca" });
const EVERY = [
  OPENCODE,
  { ...CODEX, sessions_extra: [ORCA, ...CODEX.sessions_extra] },
  { harness: "Antigravity", sessions: folder("~/.gemini/antigravity-cli/conversations", 40), sessions_extra: [folder("~/.gemini/antigravity-acp/conversations", 24, { label: "ACP" })] },
  { ...CLAUDE, sessions_extra: [folder("~/.claude-work/projects", 57, { via: "~/.claude-work" })] },
];

test("one row for each harness and home: an archive is its harness's, another home is its own, in Connect's order", () => {
  assert.deepEqual(said(rows([machine(EVERY)])), [
    ["Claude Code", "412 sessions"],
    ["Claude Code", "~/.claude-work · 57 sessions"],
    ["Codex", "138 sessions"],
    ["Codex", "Orca · 38 sessions"],
    ["Antigravity", "64 sessions"],
    ["OpenCode", "9 sessions"],
  ]);
  assert.deepEqual(said(rows([machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", 1) }])])), [["Claude Code", "1 session"]]);
  assert.deepEqual(said(rows([machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", 1204) }])])), [["Claude Code", "1,204 sessions"]]);
});

test("this computer first, then the others by name", () => {
  const two = [machine([CODEX, CLAUDE], { node: NODE.mini, name: "Attic" }), machine([CLAUDE])];
  assert.deepEqual(rows(two, { first: NODE.studio }).map((r) => [r.machine, r.name]), [["Studio", "Claude Code"], ["Attic", "Claude Code"], ["Attic", "Codex"]]);
  assert.deepEqual(rows(two).map((r) => r.machine), ["Attic", "Attic", "Studio"]);
  assert.deepEqual(said(rows([machine([CLAUDE])]), { machine: true }), [["Claude Code", "Studio · 412 sessions"]]);
});

test("what is not there, cannot be opened or holds nothing is no row; a folder said twice is counted once", () => {
  const none = { harness: "Codex", sessions: { ...folder("~/.codex/sessions", 5), exists: false } };
  assert.deepEqual(rows([machine([none, { ...CLAUDE, sessions: folder("~/.claude/projects", 0) }])]), []);
  assert.deepEqual(rows([machine([{ ...CLAUDE, sessions: folder("~/.claude/projects", 5, { unreadable: "no" }) }])]), []);
  assert.deepEqual(rows([machine([{ harness: "Codex", sessions: null }]), {}, machine(null)]), []);
  const twice = { ...CODEX, sessions_extra: [folder("~/.codex/sessions", 112), ...CODEX.sessions_extra] };
  assert.equal(rows([machine([twice])])[0].count, 138);
  // Its own folder not there: only its archive.
  assert.equal(rows([machine([{ ...none, sessions_extra: CODEX.sessions_extra }])])[0].count, 26);
});

test("a harness the record does not know, and a tool read for its usage alone, are said to be so", () => {
  const got = rows([machine([{ harness: "Devin", sessions: folder("~/.devin", 3) }, { harness: "hermes", usage_only: true, sessions: folder("~/.hermes", 2), sessions_extra: [folder("~/.hermes-2", 2)] }, CLAUDE])]);
  assert.deepEqual(got.map((r) => [r.name, r.known, r.usageOnly, r.folders.length]), [["Claude Code", true, false, 1], ["Devin", false, false, 1], ["Hermes", false, true, 1]]);
  assert.deepEqual(F.lineOf(got[2], { machine: true }), ["Studio", "usage only"]);
  // Only available, and never added: sent by the record's own name, never as the machine says it.
  assert.equal(got[0].harness, "claude-code");
});

test("without the feature: each harness's own folder alone, in the machines' order", () => {
  const got = F.foundRows([machine(EVERY)], RECORD, { extra: false, first: NODE.studio });
  assert.deepEqual(said(got), [["OpenCode", "9 sessions"], ["Codex", "112 sessions"], ["Antigravity", "40 sessions"], ["Claude Code", "412 sessions"]]);
});

test("what is sent: one for each folder not there yet, those with no session too, named for its place and machine", () => {
  const all = rows([machine([{ ...CODEX, sessions_extra: [folder("~/.codex/archived_sessions", 0, { label: "archive" }), ORCA, folder("~/x/archived_sessions", 0, { via: "Orca", label: "archive" })] }])]);
  const sent = (r, many, sources = []) => F.addsOf(r, F.rowNow(r, sources, true).missing, many);
  assert.deepEqual(sent(all[0], false)[0], { node: NODE.studio, path: "~/.codex/sessions", name: "Codex", format: { kind: "harness", harness: "codex" } });
  assert.deepEqual(all.flatMap((r) => sent(r, false).map((a) => a.name)), ["Codex", "Codex archive", "Codex (Orca)", "Codex (Orca) archive"]);
  assert.deepEqual(all.flatMap((r) => sent(r, true).map((a) => a.name)), ["Codex on Studio", "Codex archive on Studio", "Codex (Orca) on Studio", "Codex (Orca) archive on Studio"]);
  assert.deepEqual(sent(all[0], false, [source("~/.codex/sessions")]).map((a) => a.path), ["~/.codex/archived_sessions"]);
  assert.equal(F.severalMachines([machine(), machine()]), false);
  assert.equal(F.severalMachines([machine(), machine([], { node: NODE.mini })]), true);
});

test("how a row stands: all of it, part of it, and by what its folders with sessions say", () => {
  const [r] = rows([machine([CODEX])]);
  const [own, archive] = r.folders.map((f) => f.path);
  const now = (...sources) => {
    const { state, had, left } = F.rowNow(r, sources, true);
    return [state, had, left];
  };
  const is = (path, kind) => source(path, { state: { kind } });
  assert.deepEqual(now(), ["new", 0, 138]);
  assert.deepEqual(now(is(own, "ready")), ["new", 112, 26]);
  assert.deepEqual(F.lineOf(r, { machine: false, more: 26 }), ["26 more sessions"]);
  assert.deepEqual(F.lineOf(r, { machine: false, more: 1 }), ["1 more session"]);
  assert.deepEqual(now(is(own, "ready"), is(archive, "indexing")), ["reading", 138, 0]);
  assert.deepEqual(now(is(own, "ready"), is(archive, "ready")), ["read", 138, 0]);
  assert.deepEqual(now(is(own, "offline"), is(archive, "indexing")), ["offline", 138, 0]);
  assert.deepEqual(now(is(own, "failed"), is(archive, "indexing")), ["failed", 138, 0]);
  assert.deepEqual(F.rowNow(r, [is(own, "failed"), is(archive, "ready")], true).failed, [own]);
  // Another machine's is not this one's.
  assert.deepEqual(now(source(own, { node: NODE.mini })), ["new", 0, 138]);
  // One with nothing in it holds nothing up, and is still followed.
  const [empty] = rows([machine([{ ...CODEX, sessions_extra: [folder(archive, 0, { label: "archive" })] }])]);
  assert.equal(F.rowNow(empty, [is(own, "ready")], true).state, "read");
  // Taken by the hub, its source not in this device's copy yet.
  assert.equal(F.rowNow(r, [is(own, "ready")], true, new Set([F.folderKey(NODE.studio, archive)])).state, "reading");
});

test("a folder in Memory under another spelling is not offered again; another folder still is", () => {
  const [r] = rows([machine([{ ...CODEX, sessions_extra: [] }])]);
  const state = (path, more, extra = true) => F.rowNow(r, [source(path, more)], extra).state;
  for (const path of ["~/.codex/sessions/", "~//.codex/./sessions", "~\\.codex\\sessions"]) {
    assert.equal(state(path), "read", path);
    assert.equal(state(path, {}, false), "new", `${path}: as it was, without the feature`);
  }
  for (const path of ["~/.codex/sessions2", "~/.codex", "/opt/.codex/sessions", "/Users/sam/.codex/sessions", "/home/sam/.codex/sessions/", "/root/.codex/sessions", "C:\\Users\\Sam\\.codex\\sessions", "/Volumes/x/.codex/sessions", "~/.Codex/sessions"]) assert.equal(state(path), "new", path);
  // Read as another harness's, or in the open format, that folder is something else in Memory: only the same path is the same source.
  assert.equal(state("~/.codex/sessions/", { format: { kind: "harness", harness: "pi" } }), "new");
  assert.equal(state("~/.codex/sessions/", { format: { kind: "open" } }), "new");
  assert.equal(state("~/.codex/sessions", { format: { kind: "open" } }), "read");
  // Read again under the name it is kept by.
  assert.deepEqual(F.rowNow(r, [source("~/.codex/sessions/", { state: { kind: "failed" } })], true).failed, ["~/.codex/sessions/"]);
  // A Windows drive, in any case and with either slash.
  const [w] = rows([machine([{ harness: "Codex", sessions: folder("D:\\Work\\.codex\\sessions", 5) }])]);
  for (const path of ["d:/work/.codex/sessions", "D:\\Work\\.codex\\sessions\\"]) assert.equal(F.rowNow(w, [source(path)], true).state, "read", path);
  assert.equal(F.rowNow(w, [source("C:/Work/.codex/sessions")], true).state, "new");
});

test("a folder in another account's home is never taken for this one's, nor for a third's", () => {
  /** Which of these folders, each its own row, are said to be in Memory with only `had` there. */
  const said = (paths, had) => {
    const [first, ...others] = paths;
    const list = rows([machine([{ harness: "Codex", sessions: folder(first, 5), sessions_extra: others.map((p) => folder(p, 3, { via: p })) }])]);
    assert.equal(list.length, paths.length);
    return list.filter((r) => F.rowNow(r, [source(had)], true).state !== "new").flatMap((r) => r.folders.map((f) => f.path));
  };
  const [own, dev] = ["~/.codex/sessions", "/home/dev/.codex/sessions"];
  assert.deepEqual(said([own, dev], own), [own]);
  assert.deepEqual(said([own, dev], dev), [dev]);
  assert.deepEqual(said(["/home/a/.codex", "/home/b/.codex"], "/home/a/.codex"), ["/home/a/.codex"]);
  assert.deepEqual(said([own], "/Users/other/.codex/sessions"), []);
  for (const other of ["/root/.codex/sessions", "/var/home/other/.codex/sessions", "C:\\Users\\Other\\.codex\\sessions"]) assert.deepEqual(said([own], other), [], other);
});

test("with the home its machine says, a folder in it is one folder from ~/ or written whole", () => {
  const at = (path, home, more = {}) => rows([machine([{ harness: "Codex", sessions: folder(path, 5) }], { ...(home === undefined ? {} : { home }), ...more })])[0];
  const state = (r, path, more, extra = true) => F.rowNow(r, [source(path, more)], extra).state;
  const [short, whole] = ["~/.codex/sessions", "/Users/ana/.codex/sessions"];
  const r = at(short, "/Users/ana");
  for (const path of [short, whole, `${whole}/`, "/Users/ana//.codex/./sessions"]) {
    assert.equal(state(r, path), "read", path);
    assert.equal(state(r, path, {}, false), "read", `${path}: the hub refuses it again with the feature or without`);
  }
  assert.equal(state(at(whole, "/Users/ana"), short), "read", "the other way round");
  assert.equal(state(at("~", "/Users/ana"), "/Users/ana/"), "read", "the home itself");
  // Read again, and said to have failed, under the path it is kept by; nothing is sent.
  const now = F.rowNow(r, [source(whole, { state: { kind: "failed" } })], true);
  assert.deepEqual([now.state, now.failed, now.missing], ["failed", [whole], []]);
  // Kept under both from before: the one of the same path says how it stands.
  assert.equal(F.rowNow(r, [source(whole, { state: { kind: "failed" } }), source(short)], true).state, "read");

  // Another account, one whose name starts the same, another folder, and another harness's reading of this one.
  for (const path of ["/Users/ana2/.codex/sessions", "/Users/sam/.codex/sessions", "/home/ana/.codex/sessions", "/root/.codex/sessions", "/Users/ana/.codex", "/Users/ana/.codex/sessions2", "~sam/.codex/sessions", "/Users/ana/.Codex/sessions"]) assert.equal(state(r, path), "new", path);
  assert.equal(state(r, whole, { format: { kind: "harness", harness: "pi" } }), "new");
  assert.equal(state(r, whole, { format: { kind: "open" } }), "new");
  // Another machine's source, and another machine's home.
  assert.equal(state(r, whole, { node: NODE.mini }), "new");
  assert.equal(state(at(short, "/Users/sam", { node: NODE.mini }), whole, { node: NODE.mini }), "new");
  // An older machine says no home: as it was.
  for (const home of [undefined, "", null]) assert.equal(state(at(short, home), whole), "new");

  // On Windows, with either slash and in any case.
  const w = at(short, "C:\\Users\\Ana");
  for (const path of ["C:\\Users\\Ana\\.codex\\sessions", "c:/users/ana/.Codex/sessions/", "~\\.codex\\sessions", "~/.Codex/Sessions"]) assert.equal(state(w, path), "read", path);
  for (const path of ["C:\\Users\\Ana2\\.codex\\sessions", "D:\\Users\\Ana\\.codex\\sessions", "/Users/Ana/.codex/sessions"]) assert.equal(state(w, path), "new", path);
});

test("a path as it is compared: the root stays the root, and a home of nothing is none", () => {
  for (const root of ["/", "//", "/.", "/./."]) assert.equal(F.plainPath(root), "/", root);
  assert.equal(F.plainPath(""), "");
  for (const home of ["", " "]) assert.equal(F.plainPath("~/.codex", home), "~/.codex", JSON.stringify(home));
  assert.equal(F.plainPath("~/.codex/", " /Users/ana/ "), "/Users/ana/.codex");
  assert.equal(F.plainPath("~\\.Codex", " C:\\Users\\Ana "), "c:/users/ana/.codex");
});

test("the apps: only where they ran one of these, best known first, three named at the most", () => {
  assert.equal(F.appsLine([]), "");
  assert.equal(F.appsLine(["Orca"]), "Includes Orca.");
  assert.equal(F.appsLine(["T3 Code", "Orca"]), "Includes T3 Code and Orca.");
  assert.equal(F.appsLine(["T3 Code", "Orca", "Conductor"]), "Includes T3 Code, Orca and Conductor.");
  const of = (apps, harnesses = [CLAUDE]) => {
    const machines = [machine(harnesses, { apps })];
    return F.appsLine(F.appsOf(machines, rows(machines)));
  };
  assert.equal(of(["T3 Code", "Orca", "Paradev", "Conductor"]), "Includes T3 Code, Orca, Conductor and others.");
  assert.equal(of(["T3 Code", "Orca", "Paradev", "Conductor", "Emdash"]), "Includes T3 Code, Orca, Conductor and others.");
  assert.equal(of(undefined), "");
  assert.equal(of(["Orca"], [OPENCODE]), "", "none of them runs OpenCode");
  const apart = [machine([OPENCODE], { apps: ["Orca"] }), machine([CLAUDE], { node: NODE.mini, apps: ["T3 Code"] })];
  assert.deepEqual(F.appsOf(apart, rows(apart)), ["T3 Code"]);
});
