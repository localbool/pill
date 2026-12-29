// Where a project's Terminal opens (`src/terminal/projectTarget.ts`), with no page: the machine and folder its work runs
// in, the terminal already open there, and Home's Terminal for a project with neither or whose machine is away.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

const { askReuse, folderBelow, openAt, projectTerminalPlace, resolveProjectTerminalTarget: resolve, reuseAsked, reuseDone, reuseLeft, sameFolder } = await load("terminal/projectTarget");

const MAC = "nod_mac";
const BOX = "nod_box";
const up = (...nodes) => (n) => nodes.includes(n);
const project = (folders, target) => ({ target, settings: { sent: { folders } } });
const shell = (id, node, cwd, more = {}) => ({ id, node, cwd, exited: false, ...more });

test("a folder bound to a machine that is up: a shell there, in it", () => {
  assert.deepEqual(resolve(project([{ path: "/work/app", node: MAC }]), up(MAC), []), { kind: "open", node: MAC, cwd: "/work/app" });
  // The first that is up, though another stands before it, and before the machine the project runs on.
  assert.deepEqual(resolve(project([{ path: "/work/app", node: MAC }, { path: "/srv/app", node: BOX }], `node:${MAC}`), up(BOX), []), { kind: "open", node: BOX, cwd: "/srv/app" });
});

test("no folder bound: the machine the project runs on, in the first folder it has there", () => {
  assert.deepEqual(resolve(project(["~/work/app", "/srv/other"], `node:${BOX}`), up(MAC, BOX), []), { kind: "open", node: BOX, cwd: "~/work/app" });
  assert.deepEqual(resolve(project(["/work/app"], `vm:${BOX}`), up(BOX), []), { kind: "open", node: BOX, cwd: "/work/app" });
  assert.deepEqual(resolve(project([], `node:${BOX}`), up(BOX), []), { kind: "open", node: BOX }, "none there: the machine's own home");
  // One bound to another machine, away, is not a folder of this one.
  assert.deepEqual(resolve(project([{ path: "/work/app", node: MAC }], `node:${BOX}`), up(BOX), []), { kind: "open", node: BOX });
});

test("a folder no work reads any more is not opened", () => {
  assert.deepEqual(resolve(project([{ path: "/", node: MAC }, { path: "~/.ssh", node: MAC }, { path: "/work/app", node: MAC }]), up(MAC), []), { kind: "open", node: MAC, cwd: "/work/app" });
  assert.deepEqual(resolve(project(["/etc"], `node:${MAC}`), up(MAC), []), { kind: "open", node: MAC });
});

test("its machine away, a sandbox for a target, or no machine at all: the Terminal, as Home's menu opens it", () => {
  const none = { kind: "fallback" };
  assert.deepEqual(resolve(project([{ path: "/work/app", node: MAC }], `node:${MAC}`), up(BOX), [shell("t1", MAC, "/work/app")]), none);
  assert.deepEqual(resolve(project(["/work/app"]), up(MAC), []), none, "any machine is none in particular");
  assert.deepEqual(resolve(project(["/work/app"], "sandbox:auto"), up(MAC), []), none);
  for (const p of [{}, { settings: null, target: null }, { settings: { sent: null } }, { settings: { sent: { folders: "x" } }, target: 7 }]) assert.deepEqual(resolve(p, up(MAC), []), none);
  assert.deepEqual(projectTerminalPlace(none), { project: null, screen: { kind: "terminal" } });
});

test("pressed again: the terminal open there, however its folder is written, and the newest of several", () => {
  const p = project([{ path: "/work/app/", node: MAC }]);
  assert.deepEqual(resolve(p, up(MAC), [shell("t0", BOX, "/work/app"), shell("t1", MAC, "/work/app"), shell("t2", MAC, "/work/app/"), shell("t3", MAC, "/work/apple")]), { kind: "session", node: MAC, session: "t2" });
  // A machine writes a home folder whole.
  assert.deepEqual(resolve(project(["~/work/app"], `node:${MAC}`), up(MAC), [shell("t1", MAC, "/Users/me/work/app")]), { kind: "session", node: MAC, session: "t1" });
  // No folder: any terminal there.
  assert.deepEqual(resolve(project([], `node:${MAC}`), up(MAC), [shell("t1", MAC, "/tmp")]), { kind: "session", node: MAC, session: "t1" });
});

test("after a `cd`: one in the folder itself first, else one below it, and none that left it", () => {
  const p = project([{ path: "/work/app", node: MAC }]);
  const at = (...sessions) => resolve(p, up(MAC), sessions);
  const back = (session) => ({ kind: "session", node: MAC, session });
  const anew = { kind: "open", node: MAC, cwd: "/work/app" };
  assert.deepEqual(at(shell("t1", MAC, "/work/app/client")), back("t1"));
  assert.deepEqual(at(shell("t1", MAC, "/work/app"), shell("t2", MAC, "/work/app/client")), back("t1"), "in it, though one below is newer");
  assert.deepEqual(at(shell("t1", MAC, "/work/app/a"), shell("t2", MAC, "/work/app/b/c")), back("t2"), "the newest below");
  // A name that only begins the same, a folder above, one elsewhere, another machine's, one that ended, one that says none.
  for (const s of [shell("t1", MAC, "/work/app2"), shell("t1", MAC, "/work/app2/src"), shell("t1", MAC, "/work"), shell("t1", MAC, "/tmp"), shell("t1", BOX, "/work/app/client"), shell("t1", MAC, "/work/app/client", { exited: true }), shell("t1", MAC, undefined)]) assert.deepEqual(at(s), anew, `${s.node} ${s.cwd}`);
  // A project's folder under `~`, its terminal's whole.
  assert.deepEqual(resolve(project(["~/work/app"], `node:${MAC}`), up(MAC), [shell("t1", MAC, "/Users/me/work/app/src")]), back("t1"));
  assert.equal(openAt([shell("t1", MAC, "/Users/me/work/app2")], MAC, "~/work/app"), null);
});

test("one that ended is never gone back to", () => {
  const p = project([{ path: "/work/app", node: MAC }]);
  assert.deepEqual(resolve(p, up(MAC), [shell("t1", MAC, "/work/app", { exited: true })]), { kind: "open", node: MAC, cwd: "/work/app" });
  assert.deepEqual(resolve(p, up(MAC), [shell("t1", MAC, "/work/app"), shell("t2", MAC, "/work/app", { exited: true })]), { kind: "session", node: MAC, session: "t1" });
  assert.equal(openAt([shell("t1", MAC, "/work/app", { exited: true })], MAC), null);
});

test("the same folder", () => {
  for (const [a, b] of [["/work/app", "/work/app/"], ["~/app", "/home/me/app"], ["/Users/me/app/", "~/app"], ["~", "/root"], ["~/app", "C:\\Users\\me\\app"], ["/", "/"], ["C:\\work\\", "C:/work"]]) assert.equal(sameFolder(a, b), true, `${a} ${b}`);
  for (const [a, b] of [["/work/app", "/work/ap"], ["/home/me/app", "/home/you/app"], ["~/app", "/work/app"], ["~/app", "/home/me/x/app"], ["~/app", "/rooted/app"], ["", "/"], ["/work", ""]]) assert.equal(sameFolder(a, b), false, `${a} ${b}`);
});

test("a folder below another", () => {
  for (const [a, b] of [["/work/app/src", "/work/app"], ["/work/app/a/b/", "/work/app/"], ["/home/me/app/src", "~/app"], ["/Users/me/app", "~"], ["/root/x", "~"], ["~/app/src", "/home/me/app"], ["/work", "/"], ["C:\\work\\app", "C:\\"], ["C:\\Users\\me\\app\\src", "~/app"]]) assert.equal(folderBelow(a, b), true, `${a} ${b}`);
  for (const [a, b] of [["/work/app", "/work/app/"], ["/work/app2", "/work/app"], ["/work", "/work/app"], ["/tmp", "/work/app"], ["/home/me/app2", "~/app"], ["/home/me/app", "~/app"], ["/home/you/app/src", "/home/me/app"], ["/homes/me", "~"], ["/", "/"], ["", "/"], ["/work", ""]]) assert.equal(folderBelow(a, b), false, `${a} ${b}`);
});

test("its address, and the word that one already open there will do, for that move alone", () => {
  assert.deepEqual(projectTerminalPlace({ kind: "open", node: MAC, cwd: "/work/app" }), { project: null, screen: { kind: "terminal", node: MAC, cwd: "/work/app" } });
  assert.deepEqual(projectTerminalPlace({ kind: "open", node: MAC }), { project: null, screen: { kind: "terminal", node: MAC } });
  assert.deepEqual(projectTerminalPlace({ kind: "session", node: MAC, session: "t1" }), { project: null, screen: { kind: "terminal", node: MAC, session: "t1" } });
  assert.equal(reuseAsked(MAC, "/work/app"), false, "New terminal, and Files' own, open a new one");
  askReuse({ kind: "open", node: MAC, cwd: "/work/app" });
  assert.equal(reuseAsked(MAC, "/work/app"), true);
  assert.equal(reuseAsked(MAC), false, "another address");
  reuseDone();
  assert.equal(reuseAsked(MAC, "/work/app"), false);
  askReuse({ kind: "open", node: MAC });
  askReuse({ kind: "fallback" });
  assert.equal(reuseAsked(MAC), false, "a later press elsewhere takes it back");
});

test("from off the Terminal's screen, a terminal closed elsewhere since is never gone back to", () => {
  const p = project([{ path: "/work/app", node: MAC }]);
  // The list as it was when the Terminal was last on screen still has it: nothing of it is asked.
  const to = resolve(p, up(MAC), []);
  assert.deepEqual(to, { kind: "open", node: MAC, cwd: "/work/app" });
  askReuse(to);
  reuseLeft(projectTerminalPlace(to));
  assert.equal(reuseAsked(MAC, "/work/app"), true, "there now, and the list read again");
  assert.equal(openAt([shell("t9", BOX, "/work/app")], MAC, "/work/app"), null, "closed since: a new one opens");
  assert.equal(openAt([shell("t1", MAC, "/work/app")], MAC, "/work/app")?.id, "t1", "open still: that one");
  reuseDone();
});

test("left before it was answered, its word goes with it: Open in Terminal opens a new one", () => {
  const to = { kind: "open", node: MAC, cwd: "/work/app" };
  const at = (screen, project = null) => ({ project, screen });
  for (const [left, why] of [
    [at({ kind: "none" }, "prj_a"), "another screen"],
    [at({ kind: "files", node: MAC }), "Files"],
    [at({ kind: "terminal" }), "the Terminal, on none named"],
    [at({ kind: "terminal", node: MAC, session: "t1" }), "a terminal of its own"],
    [at({ kind: "terminal", node: BOX, cwd: "/work/app" }), "another machine"],
    [at({ kind: "terminal", node: MAC, cwd: "/work/other" }), "another folder"],
  ]) {
    askReuse(to);
    reuseLeft(projectTerminalPlace(to));
    assert.equal(reuseAsked(MAC, "/work/app"), true, "kept where it went");
    reuseLeft(left);
    reuseLeft(projectTerminalPlace(to));
    assert.equal(reuseAsked(MAC, "/work/app"), false, why);
  }
  // Pressed again at its own address while its shell opens: gone once that is the address.
  askReuse(to);
  reuseLeft(at({ kind: "terminal", node: MAC, session: "t2" }));
  assert.equal(reuseAsked(MAC, "/work/app"), false);
});

test("the Sidebar asks the list only while the Terminal is on screen, and the frame says where the page is", () => {
  const source = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  assert.match(source("shell/Sidebar.tsx"), /place\(\)\.screen\.kind === "terminal" \? sessionsSure\(\) : \[\]/);
  assert.match(source("terminal/TerminalScreen.tsx"), /reuseAsked\(s\.node, s\.cwd\) \? openAt\(sessionsSure\(\), s\.node, s\.cwd\) : null/);
  assert.match(source("App.tsx"), /createEffect\(place, reuseLeft\);/);
});
