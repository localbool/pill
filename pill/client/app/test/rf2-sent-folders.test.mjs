// RF-2: a project's folders sent with its work, each bound to a machine or to any (`settings.sent.folders`). The pure
// helpers the Folders section, its sheet and Files read: the wire's two shapes (a bare path when
// unbound, `{ path, node }` when bound) read and written back, the machine each says, what the sheet refuses before
// sending, and which machine's Files root offers each folder.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const P = await load("settings/projectPage");
const A = "nod_01AAAAAAAAAAAAAAAAAAAAAAAA";
const B = "nod_01BBBBBBBBBBBBBBBBBBBBBBBB";
const nodes = [
  { id: A, name: "Studio" },
  { id: B, name: "Abdullah’s MacBook Pro" },
  { id: "nod_gone", name: "Old box", revoked: true },
  { id: "nod_sbx", name: "sandbox-1", sandbox: "sbx_1" },
  { id: "nod_am", name: "Agent server", agent_managed: { integration: "x" } },
];

test("both wire shapes are read, and written back as they came", () => {
  const raw = ["~/work/film", { path: "/srv/app", node: A }, { path: "/srv/any", node: null }, { path: "/srv/any2" }, 7, "", { node: A }];
  const read = P.foldersOf(raw);
  assert.deepEqual(read, [
    { path: "~/work/film", node: null },
    { path: "/srv/app", node: A },
    { path: "/srv/any", node: null },
    { path: "/srv/any2", node: null },
  ]);
  assert.deepEqual(read.map(P.folderWire), ["~/work/film", { path: "/srv/app", node: A }, "/srv/any", "/srv/any2"]);
  assert.deepEqual(P.folderWire({ path: "  ~/x ", node: null }), "~/x");
  assert.deepEqual(P.projectFolders({ settings: { sent: { folders: ["~/a", { path: "~/b", node: B }] } } }), [
    { path: "~/a", node: null },
    { path: "~/b", node: B },
  ]);
  assert.deepEqual(P.projectFolders({}), []);
  assert.deepEqual(P.projectFolders({ settings: { sent: null } }), []);
});

test("only the owner's machines are offered, by name; a folder's machine said in Machine words", () => {
  assert.deepEqual(P.machineChoices(nodes), [
    { value: B, name: "Abdullah’s MacBook Pro" },
    { value: A, name: "Studio" },
  ]);
  assert.deepEqual(P.machineWord(null, nodes), { word: "Any machine", fault: false });
  assert.deepEqual(P.machineWord(A, nodes), { word: "Studio", fault: false });
  assert.deepEqual(P.machineWord("nod_gone", nodes), { word: "Unavailable machine", fault: true });
  assert.deepEqual(P.machineWord("nod_never", nodes), { word: "Unavailable machine", fault: true });
  for (const n of [null, A, "nod_gone"]) assert.ok(!/node/i.test(P.machineWord(n, nodes).word));
  assert.equal(P.firstMachine([{ value: A }]), A);
  assert.equal(P.firstMachine([{ value: A }, { value: B }]), "");
  assert.equal(P.firstMachine([]), "");
});

test("the sheet refuses what the hub would before sending; the same path may stand on two machines", () => {
  const list = [
    { path: "~/work/app", node: A },
    { path: "/srv/data", node: null },
  ];
  assert.equal(P.folderFault("  ", null, list, null), "Enter a folder.");
  assert.equal(P.folderFault("work/app", null, list, null), "Start with / or ~/.");
  assert.equal(P.folderFault("~/work/../etc", null, list, null), "No .. in the path.");
  assert.equal(P.folderFault("~/work/app/", A, list, null), "Already in the list.");
  assert.equal(P.folderFault("~/./work//app/.", A, list, null), "Already in the list.", "the same folder, put in one form as the hub does");
  assert.equal(P.folderFault("/srv\\data", null, list, null), "Already in the list.");
  assert.equal(P.folderFault("~/work/.app", A, list, null), "", "a dot name is a name");
  assert.equal(P.folderFault("~/work/app", B, list, null), "", "another machine");
  assert.equal(P.folderFault("~/work/app", null, list, null), "", "any machine beside one bound");
  assert.equal(P.folderFault("~/work/app", A, list, 0), "", "itself, as edited");
  assert.equal(P.folderRefusal("a task names the folders it needs, never a whole machine, home or system folder: `~` is too broad"), "Too broad. Pick a project folder.");
  assert.equal(P.folderRefusal("a task never reads a folder that holds keys, logins or Pill's own state: `~/.ssh`"), "Holds keys, logins or Pill's own state.");
  assert.equal(P.folderRefusal("something else"), "");
});

test("a folder is added, replaced and taken out of the list in place", () => {
  const list = [
    { path: "~/a", node: null },
    { path: "~/b", node: A },
  ];
  assert.deepEqual(P.foldersAfter(list, null, { path: "~/c", node: B }), [...list, { path: "~/c", node: B }]);
  assert.deepEqual(P.foldersAfter(list, 1, { path: "~/b", node: null }), [list[0], { path: "~/b", node: null }]);
  assert.deepEqual(P.foldersAfter(list, 0, null), [list[1]]);
  assert.deepEqual(list.length, 2, "never changed in place");
});

test("Files offers a bound folder on its own machine only, an unbound one where the project runs", () => {
  const bound = { path: "~/b", node: A };
  const any = { path: "~/a", node: null };
  assert.equal(P.folderShownOn(bound, "", A), true);
  assert.equal(P.folderShownOn(bound, "", B), false);
  assert.equal(P.folderShownOn(bound, `node:${B}`, A), true, "its binding over the project's target");
  assert.equal(P.folderShownOn(any, "", A), true);
  assert.equal(P.folderShownOn(any, "", B), true);
  assert.equal(P.folderShownOn(any, `node:${A}`, B), false);
  assert.equal(P.folderShownOn(any, `vm:${A}`, A), true);
  assert.equal(P.folderShownOn(any, "sandbox:sbx_1", B), true);
});

test("the sheet saves on the list and row it opened on, never on one synced since (Step 4 P2-2)", () => {
  const row = { id: "prj_1", rev: 7, settings: { sent: { folders: ["~/a", { path: "/srv/b", node: A }, "~/c"], credentials: ["key"], connections: ["con_1"] } } };
  const snap = P.folderSnap(row, P.projectFolders(row), 1);
  assert.equal(snap.at, 1);
  assert.equal(snap.row, row, "the row as opened, whose revision the write is sent at");
  // A sync while the sheet is open drops `~/a`: the edit still replaces `/srv/b`, on the list as opened.
  const synced = { ...row, rev: 8, settings: { sent: { folders: [{ path: "/srv/b", node: A }, "~/c"] } } };
  assert.deepEqual(P.projectFolders(synced)[1], { path: "~/c", node: null }, "the premise: the index moved");
  const edited = P.foldersAfter(snap.folders, snap.at, { path: "/srv/b2", node: B });
  assert.deepEqual(edited.map(P.folderWire), ["~/a", { path: "/srv/b2", node: B }, "~/c"]);
  const removed = P.foldersAfter(snap.folders, snap.at, null);
  assert.deepEqual(removed.map(P.folderWire), ["~/a", "~/c"], "the folder opened is the one taken out");
  assert.deepEqual(P.sentWire(snap.row, removed), { folders: ["~/a", "~/c"], credentials: ["key"], connections: ["con_1"] }, "credentials and connections as held");
  // The snapshot is a copy: editing the list it came from moves nothing.
  const list = P.projectFolders(row);
  const own = P.folderSnap(row, list, 0);
  list[0].path = "~/moved";
  assert.equal(own.folders[0].path, "~/a");
  // A new folder, and an index no longer there, add.
  assert.equal(P.folderSnap(row, list, -1).at, null);
  assert.equal(P.folderSnap(row, list, 9).at, null);
  assert.deepEqual(P.sentWire({}, []), { folders: [], credentials: [], connections: [] });
});

test("the hub's limit on a project's folders reads in the sheet's words (Step 4 Minor 1)", () => {
  assert.equal(P.folderRefusal("a project sends at most 32 folders"), "At most 32 folders.");
  assert.equal(P.folderRefusal("a task names at most 32 paths"), "At most 32 folders.");
  assert.equal(P.folderRefusal("`/srv/x` is bound to a machine that is not one of the workspace's: pick another, or any machine"), "Machine not available.");
});

test("refused as changed elsewhere, the sheet takes the list as it is now and finds its folder in it, or says it is gone", () => {
  const row = (rev, folders) => ({ id: "prj_1", rev, settings: { sent: { folders } } });
  const was = { path: "/srv/b", node: A };
  const now = row(8, ["~/new", { path: "/srv/b/", node: A }, { path: "/srv/b", node: B }]);
  const again = P.folderResnap(now, P.projectFolders(now), was);
  assert.equal(again.at, 1, "by its path and machine, wherever it moved to");
  assert.equal(again.row, now, "saved at the revision it is at now");
  assert.deepEqual(P.foldersAfter(again.folders, again.at, { path: "/srv/b2", node: A }).map(P.folderWire), ["~/new", { path: "/srv/b2", node: A }, { path: "/srv/b", node: B }], "nothing of the other change lost");
  const gone = row(9, ["~/new", { path: "/srv/b", node: B }]);
  assert.equal(P.folderResnap(gone, P.projectFolders(gone), was), null, "removed there: nothing left to edit");
  assert.equal(P.folderResnap(gone, P.projectFolders(gone), null).at, null, "a new folder is still new");
});

test("a folder no work reads now says so in its row, as the hub leaves it out", () => {
  for (const path of ["/", "~", "~/", "/Users", "/Users/ana", "/home/ana/", "/users/ana/library", "~/Library", "/System/Volumes/Data/Users", "/Volumes/Macintosh HD/Users/ana", "/etc", "~/.ssh", "/srv/app/.aws/x", "~/.pill/hub", "/etc/shadow", "work/app", "~/a/../b"]) {
    assert.equal(P.folderUnsupported(path), true, path);
    assert.deepEqual(P.folderWord({ path, node: A }, nodes), { word: "Unsupported", fault: true }, path);
  }
  for (const path of ["~/work/app", "/srv/app", "/Users/ana/work", "/Volumes/External/pill", "/Volumes/External", "~/work/.pill/x", "/etc/nginx"]) {
    assert.equal(P.folderUnsupported(path), false, path);
  }
  assert.deepEqual(P.folderWord({ path: "/srv/app", node: A }, nodes), { word: "Studio", fault: false });
});
