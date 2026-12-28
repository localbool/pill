// Slice F1 of the unified Files: the three typed reads of the Files contract (`files.volumes`, `files.find`,
// `files.recent`) with the soft fallback, the path helpers, and every error text of the contract mapped to the app's
// own sentence. Read with no page: `files/explorer.ts` and `files/filesReads.ts` over a stand-in wire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const X = await load("files/explorer");
const Y = await load("files/filesReads", { "../sync": "const link = () => 0, read = null, the = null;" });
const { hygiene } = await load("assistant/logic");

const MAC = { node: "nod_1", os: "macos", home: "/Users/ana", volumes_rev: 3, refreshed_at: 1 };
const HOME = { id: "vol:home", name: "Home", path: "/Users/ana", kind: "home", status: "ready", index: "ready" };
const SYS = { id: "vol:system", name: "Startup disk", path: "/", kind: "internal", status: "ready", index: "off", total_bytes: 994_662_584_320, available_bytes: 412_300_000_000 };
const SSD = { id: "vol:projects-ssd-1a2b3c4d", name: "Projects SSD", path: "/Volumes/Projects SSD", kind: "external", status: "ready", index: "building", total_bytes: 2_000_000_000_000, available_bytes: 1_250_000_000_000 };
const USB = { id: "vol:sandisk-9f8e7d6c", name: "SANDISK", path: "/Volumes/SANDISK", kind: "removable", status: "needs_permission", permission_kind: "macos_removable_volumes", permission_subject: "Terminal", index: "off" };

// ------------------------------------------------------------------ path helpers

test("a query is a path exactly as the node reads one", () => {
  for (const q of ["/", "/etc/hosts", "~", "~/Documents", "~\\Desktop", "C:\\Users", "d:/work", "  /srv  "]) assert.equal(X.isJumpQuery(q), true, q);
  for (const q of ["", "readme", "~ana", "C:", "src/app.ts", "\\\\server\\share", "./x"]) assert.equal(X.isJumpQuery(q), false, q);
});

test("a leading ~ is the home folder, on either system", () => {
  assert.equal(X.expandHome("~", "/Users/ana"), "/Users/ana");
  assert.equal(X.expandHome("~/Documents/a.md", "/Users/ana/"), "/Users/ana/Documents/a.md");
  assert.equal(X.expandHome("~\\Desktop", "C:\\Users\\ana"), "C:\\Users\\ana\\Desktop");
  assert.equal(X.expandHome("/srv", "/Users/ana"), "/srv");
  assert.equal(X.expandHome("~/x", ""), "~/x", "no home known yet");
});

test("a path's location is the volume with the longest mount that holds it", () => {
  const list = [HOME, SYS, SSD, USB];
  assert.equal(X.volumeAt("/Users/ana/Documents/a.md", list).id, "vol:home");
  assert.equal(X.volumeAt("/Volumes/Projects SSD/app/src", list).id, SSD.id);
  assert.equal(X.volumeAt("/Volumes/Projects SSD", list).id, SSD.id);
  assert.equal(X.volumeAt("/Volumes/Projects SSD2/x", list).id, "vol:system", "a sibling with a longer name is not under it");
  assert.equal(X.volumeAt("/etc/hosts", list).id, "vol:system");
  const win = [{ id: "vol:system", name: "C:", path: "C:\\", kind: "internal" }, { id: "vol:d", name: "D:", path: "D:\\", kind: "external" }, { id: "vol:home", name: "Home", path: "C:\\Users\\ana", kind: "home" }];
  assert.equal(X.volumeAt("c:/users/ana/x.txt", win).id, "vol:home", "Windows compares without case and with either separator");
  assert.equal(X.volumeAt("D:\\photos", win).id, "vol:d");
  assert.equal(X.volumeAt("\\\\?\\C:\\Windows", win).id, "vol:system", "the verbatim prefix is read as the plain path");
  assert.equal(X.volumeAt("/x", []), undefined);
});

test("a drive that is gone is named from the kept list, else from its mount path", () => {
  const kept = [HOME, SYS, SSD];
  assert.equal(X.volumeName(kept, SSD.id, "/Volumes/Projects SSD/a"), "Projects SSD");
  assert.equal(X.volumeName(kept, "vol:other-00000000", "/Volumes/Projects SSD/a"), "Projects SSD", "an id made again after a restart: by path");
  assert.equal(X.volumeName([], "vol:x", "/Volumes/SANDISK/DCIM/a.jpg"), "SANDISK");
  assert.equal(X.volumeName([], null, "/media/ana/BACKUP/x"), "BACKUP");
  assert.equal(X.volumeName([], null, "E:\\photos"), "E:");
  assert.equal(X.mountName("/Volumes/Projects SSD/"), "Projects SSD");
});

test("the volumes diff is by id, then by path; a path under another id is neither", () => {
  const plugged = X.diffVolumes([HOME, SYS], [HOME, SYS, SSD]);
  assert.deepEqual(plugged.connected.map((v) => v.name), ["Projects SSD"]);
  assert.deepEqual(plugged.disconnected, []);
  const pulled = X.diffVolumes([HOME, SYS, SSD], [HOME, SYS]);
  assert.deepEqual(pulled.disconnected.map((v) => v.name), ["Projects SSD"]);
  const renamedId = X.diffVolumes([SSD], [{ ...SSD, id: "vol:projects-ssd-ffffffff" }]);
  assert.deepEqual([renamedId.connected.length, renamedId.disconnected.length], [0, 0]);
  assert.equal(X.volumesMoved(4, 1), true, "a restarted node starts again at 1: another value, not a larger one");
  assert.equal(X.volumesMoved(4, 4), false);
  assert.equal(X.volumesMoved(null, 1), true);
});

test("a location's second line: Home's path, else its kind and sizes, by system", () => {
  assert.equal(X.locationLine(HOME, "macos"), "/Users/ana");
  assert.equal(X.locationLine(SYS, "macos"), "This Mac's disk, 412 GB free of 995 GB");
  assert.equal(X.locationLine({ ...SYS, name: "C:" }, "windows"), "System drive, 412 GB free of 995 GB");
  assert.equal(X.locationLine({ ...SYS, name: "System" }, "linux"), "System disk, 412 GB free of 995 GB");
  assert.equal(X.locationLine(USB, "macos"), "USB drive", "sizes left out when not sent");
  assert.equal(X.bytesWords(999_999), "1 MB", "never 1000 KB");
  assert.equal(X.bytesWords(999_499), "999 KB");
  assert.equal(X.bytesWords(999_999_999_999), "1 TB");
  assert.equal(X.bytesWords(1), "1 byte");
  assert.equal(X.bytesWords(999), "999 bytes");
  assert.equal(X.bytesWords(1_500), "1.5 KB");
  assert.equal(X.locationLine({ ...SSD, kind: "network" }, "macos"), "Network drive, 1.3 TB free of 2 TB");
});

// ------------------------------------------------------------------ the permission and trouble sentences

test("each state of a location reads in the app's words, never the node's hint", () => {
  const ctx = { name: "SANDISK", machine: "Studio Mac", os: "macos" };
  const t = (v, c = ctx) => X.troubleOf(v, c);
  assert.equal(t({ status: "ready" }), null);
  const rem = t({ status: "needs_permission", permission_kind: "macos_removable_volumes", permission_subject: "Terminal", hint: "System Settings → Privacy → retry" });
  assert.equal(rem.word, "Needs access");
  assert.equal(rem.fault, false, "Needs access is never red");
  assert.equal(rem.icon, "i-lock");
  assert.equal(rem.title, "SANDISK needs access");
  assert.equal(rem.sentence, "Allow Terminal to read removable drives on Studio Mac.");
  assert.deepEqual(rem.steps, ["Open System Settings on Studio Mac.", "Go to Privacy & Security, then Files and Folders.", "Under Terminal, turn on Removable Volumes."]);
  const ff = t({ status: "needs_permission", permission_kind: "macos_files_and_folders", permission_subject: "iTerm", kind: "home" }, { ...ctx, name: "Home", folders: ["/Users/ana/Desktop", "/Users/ana/Documents"] });
  assert.equal(ff.title, "Some folders in Home need access");
  assert.equal(ff.sentence, "Allow iTerm to read Desktop and Documents on Studio Mac.");
  assert.equal(ff.steps[2], "Under iTerm, turn on Desktop and Documents.");
  const fda = t({ status: "needs_permission", permission_kind: "macos_full_disk_access" });
  assert.equal(fda.sentence, "Give pill-node Full Disk Access on Studio Mac.", "no subject: the node's own program");
  assert.deepEqual(fda.steps.slice(1), ["Go to Privacy & Security, then Full Disk Access.", "Turn on pill-node."]);
  assert.equal(t({ status: "needs_permission", permission_kind: "tccd_interrupted" }).sentence, "macOS did not say whether this can be read. Check again. If it keeps happening, restart Studio Mac.");
  assert.equal(
    t({ status: "needs_permission", permission_kind: "os_denied" }, { name: "D:", machine: "Desk PC", os: "windows" }).sentence,
    "Windows did not let Pill read D: on Desk PC. Give this account access to the drive, or sign in to the share, then check again.",
  );
  assert.equal(
    t({ status: "needs_permission", permission_kind: "os_denied" }, { name: "backup", machine: "nas", os: "linux", path: "/mnt/backup" }).sentence,
    "The account Pill runs under on nas is not allowed to read /mnt/backup. Change the folder's permissions or the drive's mount options, then check again.",
  );
  const bad = t({ status: "unreadable" });
  assert.deepEqual([bad.word, bad.fault, bad.title], ["Can't be read", true, "SANDISK can't be read"]);
  assert.equal(bad.sentence, "SANDISK could not be read. Check that the drive is connected and working, then check again.");
  assert.equal(t({ status: "unreadable", kind: "network" }, { ...ctx, name: "Team share" }).sentence, "Team share did not answer. Check the network on Studio Mac, then check again.");
  const gone = t({ status: "unmounted" });
  assert.deepEqual([gone.word, gone.title, gone.sentence, gone.icon], ["Not connected", "SANDISK is not connected", "Plug it into Studio Mac, then check again.", "i-plug"]);
  // A permission kind or a status from a newer node: the hint, cleaned of arrows and "retry", is the fallback.
  const newer = t({ status: "needs_permission", permission_kind: "macos_new_thing", hint: "allow it in Settings → Privacy, then retry" });
  assert.equal(newer.sentence, "Allow it in Settings, then Privacy, then check again.");
  assert.equal(t({ status: "frozen", hint: "" }).word, "Can't be read");
});

test("a folder or file read that failed reads its status first, and falls back to the shipped words", () => {
  const ctx = { machine: "Studio Mac", os: "macos", path: "/Volumes/Projects SSD/app", kept: [HOME, SYS, SSD] };
  const gone = X.failureOf({ status: "unmounted", volume_id: SSD.id, hint: "plug it in" }, "/Volumes/Projects SSD/app: no such file", ctx);
  assert.equal(gone.text, "Projects SSD is not connected");
  const left = X.failureOf({ status: "unmounted", volume_id: SSD.id }, "x", { ...ctx, wasListed: true });
  assert.deepEqual([left.trouble.title, left.trouble.sentence], ["Projects SSD was disconnected", "Plug it into Studio Mac again to keep browsing it."]);
  const locked = X.failureOf({ status: "needs_permission", permission_kind: "macos_removable_volumes", permission_subject: "Ghostty", volume_id: USB.id }, "x", { ...ctx, path: "/Volumes/SANDISK", kept: [USB] });
  assert.equal(locked.trouble.sentence, "Allow Ghostty to read removable drives on Studio Mac.");
  assert.equal(locked.text, "SANDISK needs access");
  // An older node sends `error` alone: the shipped `readError` words.
  assert.deepEqual(X.failureOf(null, "/a/b: No such file or directory (os error 2)", ctx), { trouble: null, text: "Not found" });
  assert.deepEqual(X.failureOf({}, "Studio Mac is away", ctx), { trouble: null, text: "Studio Mac is offline" });
  assert.equal(X.failureOf({ status: "ready" }, "/a: permission denied", ctx).text, "No permission to read this");
});

// ------------------------------------------------------------------ every error text of 8.1

test("every error text of the three reads maps to the app's sentence, and none is shown raw", () => {
  const m = "Studio Mac";
  const cases = [
    // [hub text, kind, title, fallback, retry, log]
    ["Studio Mac is away", "offline", "Studio Mac is offline", false, false, false],
    ["no machine is connected", "offline", "Studio Mac is offline", false, false, false],
    ["the machine went away", "offline", "Studio Mac is offline", false, false, false],
    // The hub's 20 seconds ran out: an up-to-date machine that was slow, never an older one (Hive's ruling on Review 1).
    ["the machine did not answer", "failed", null, false, true, true],
    ["offline", "offline", "You're offline", false, false, false],
    ["the line dropped", "offline", "Connection dropped", false, false, false],
    ["Studio Mac runs a pill.dev from before its volumes, Quick Go-To and recent files: update this machine's pill.dev, then retry", "older_machine", "Studio Mac needs an update", true, false, false],
    ["`files.volumes` is not one of the reads", "older_hub", "", true, false, false],
    ["`files.find` is not one of the reads", "older_hub", "", true, false, false],
    ["`files.recent` is not one of the reads", "older_hub", "", true, false, false],
    ["the arguments of `files.find`: unknown field `qurey`", "failed", null, false, true, true],
    ["no machine is paired as nod_9; connected: Studio Mac, hub (the hub's kept files)", "failed", null, false, true, true],
    ["a query is one line of at most 512 characters", "failed", null, false, true, true],
    ["the machine answered something else", "failed", null, false, true, true],
    ["the volumes could not be looked at: Input/output error (os error 5)", "failed", null, false, true, true],
    ["the search stopped: index locked", "failed", null, false, true, true],
    ["the look stopped: EIO", "failed", null, false, true, true],
    ["there is no place plc_01M9Q5M6DE0H6625ENGTY2MMXJ", "failed", null, false, true, true],
    ["more than one machine is connected: say which place", "failed", null, false, true, true],
    ["the hub's own machine has no volumes or index here: name a connected machine", "failed", null, false, true, true],
    ["a path may be at most 4096 characters", "failed", null, false, true, true],
    ["a path is one line, with no control characters", "failed", null, false, true, true],
    ["a path may not climb out with `..`", "failed", null, false, true, true],
    ["files on a node are read on the hub", "failed", null, false, true, true],
    ["this conversation can't read files on the owner's machines", "failed", null, false, true, true],
    ["only the member, the hub or a thread reads files on a node", "failed", null, false, true, true],
    ["this hub reads no files yet", "failed", null, false, true, true],
    ["`files.find` is not a read of files on a node", "failed", null, false, true, true],
    ["", "failed", null, false, true, true],
  ];
  const failLine = { root: "The locations did not load. Check the connection and try again.", goto: "Go to file did not answer. Check the connection and try again.", recent: "Recent files did not load. Check the connection and try again." };
  for (const where of ["root", "goto", "recent"]) {
    for (const [text, kind, title, fallback, retry, log] of cases) {
      const t = X.filesTrouble(text, m, where);
      assert.equal(t.kind, kind, `${where}: ${text}`);
      assert.equal(t.title, title ?? failLine[where], `${where}: ${text}`);
      assert.deepEqual([t.fallback, t.retry, t.log], [fallback, retry, log], `${where}: ${text}`);
      const shown = `${t.title} ${t.sentence}`;
      // ("offline" is this device's own one word, and "You're offline" says it.)
      if (text && text !== "offline") assert.ok(!shown.includes(text), `the hub's text is never shown: ${text}`);
      assert.ok(!/`|pill\.dev|retry|nod_|plc_/.test(shown), `${where}: ${shown}`);
      assert.deepEqual(hygiene(shown), [], shown);
    }
  }
  assert.equal(X.filesTrouble("Studio Mac is away", m, "root").sentence, "Its files show again when it is back online.");
  assert.equal(X.filesTrouble("Studio Mac is away", m, "goto").sentence, "Its files can be searched when it is back online.");
  const gate = "Studio Mac runs a pill.dev from before its volumes, Quick Go-To and recent files: update this machine's pill.dev, then retry";
  assert.equal(X.filesTrouble(gate, m, "root").sentence, "Update Pill on Studio Mac to see its drives and recent files.");
  assert.equal(X.filesTrouble(gate, m, "goto").sentence, "Update Pill on Studio Mac to search its files. A typed path still opens.");
  assert.deepEqual(X.olderMachineTrouble(m, "root"), X.filesTrouble(gate, m, "root"));
  assert.equal(X.filesTrouble("the machine went away", "", "root").title, "The machine is offline");
});

// ------------------------------------------------------------------ the fallback and the reads over a wire

/** A stand-in for the hub: each named read answers or refuses, and the folder and file reads answer from `tree`. */
function wire({ reads = {}, tree = {}, home = "/Users/ana" } = {}) {
  const asked = [];
  const logged = [];
  let line = 1;
  return {
    asked,
    logged,
    reconnect: () => line++,
    read: async (name, args) => {
      asked.push([name, args]);
      const r = reads[name];
      if (r === undefined) throw new Error(`\`${name}\` is not one of the reads`);
      if (r instanceof Error) throw r;
      return typeof r === "function" ? r(args) : structuredClone(r);
    },
    files: async (ask) => {
      asked.push([ask.what, ask]);
      const path = String(ask.path).replace(/^~(?=\/|$)/, home);
      const at = tree[path];
      if (ask.what === "folder") {
        if (at === "folder") return { page: { path, entries: [], node: ask.node }, piece: null };
        if (at && typeof at === "object" && at.error) return { page: { path, entries: [], error: at.error, ...(at.failure ?? {}) }, piece: null };
        return { page: { path, entries: [], error: at === "file" ? `${path} is not a folder` : `${path}: No such file or directory (os error 2)` }, piece: null };
      }
      if (at === "file") return { page: null, piece: { path, offset: 0, size: 42, length: 1, base64: "" } };
      if (at && typeof at === "object" && at.error) return { page: null, piece: { path, error: at.error, ...(at.failure ?? {}) } };
      return { page: null, piece: { path, error: `${path}: No such file or directory (os error 2)` } };
    },
    line: () => line,
    log: (m) => logged.push(m),
  };
}

test("a hub without the reads: Home alone, no Recent, and Go to file opens a typed path only", async () => {
  const w = wire({ tree: { "/Users/ana": "folder", "/Users/ana/notes.md": "file", "/srv": "folder" } });
  const f = Y.filesReads(w);
  const vols = await f.volumes("nod_1", "Studio Mac");
  assert.equal(vols.ok, true);
  assert.equal(vols.answer.fallback, true);
  assert.deepEqual(vols.answer.volumes.map((v) => [v.id, v.name, v.path, v.kind, v.status, v.index]), [["vol:home", "Home", "/Users/ana", "home", "ready", "off"]]);
  assert.equal(vols.answer.os, "macos");
  assert.equal(vols.trouble, undefined, "an older hub falls back without a word");
  assert.equal(await f.recent("nod_1", "Studio Mac"), null, "no Recent section");
  // Learned once on this line: the named reads are not asked again.
  const before = w.asked.filter(([n]) => n.startsWith("files.")).length;
  const again = await f.volumes("nod_1", "Studio Mac");
  assert.equal(again.answer.fallback, true);
  // A typed path: a folder read, then a file read.
  const folder = await f.find("nod_1", "Studio Mac", { query: "/srv", home: "/Users/ana" });
  assert.deepEqual([folder.answer.path_jump.status, folder.answer.path_jump.kind, folder.answer.hits[0].path, folder.answer.hits[0].via], ["found", "folder", "/srv", "path"]);
  const file = await f.find("nod_1", "Studio Mac", { query: "~/notes.md", home: "/Users/ana" });
  assert.deepEqual([file.answer.path_jump.status, file.answer.path_jump.kind, file.answer.hits[0].name, file.answer.hits[0].size], ["found", "file", "notes.md", 42]);
  const none = await f.find("nod_1", "Studio Mac", { query: "~/nope", home: "/Users/ana" });
  assert.deepEqual([none.answer.path_jump.status, none.answer.path_jump.path, none.answer.hits.length], ["not_found", "/Users/ana/nope", 0]);
  // A name is no path: nothing is searched, nothing is asked.
  const asks = w.asked.length;
  const name = await f.find("nod_1", "Studio Mac", { query: "readme", home: "/Users/ana" });
  assert.deepEqual([name.answer.hits.length, name.answer.path_jump, name.answer.fallback], [0, null, true]);
  assert.equal(w.asked.length, asks);
  assert.equal(w.asked.filter(([n]) => n.startsWith("files.")).length, before, "never asked of this hub again on this line");
  // A new line may reach a newer hub: it is asked again.
  w.reconnect();
  await f.volumes("nod_1", "Studio Mac");
  assert.equal(w.asked.filter(([n]) => n === "files.volumes").length, 2);
});

test("a machine from before the reads: the same fallback, said once, and not asked again until Check again", async () => {
  const w = wire({ reads: { "files.volumes": new Error("Old Mac runs a pill.dev from before its volumes, Quick Go-To and recent files: update this machine's pill.dev, then retry"), "files.find": new Error("Old Mac runs a pill.dev from before its volumes, Quick Go-To and recent files: update this machine's pill.dev, then retry"), "files.recent": new Error("Old Mac runs a pill.dev from before its volumes, Quick Go-To and recent files: update this machine's pill.dev, then retry") }, tree: { "/Users/ana": "folder" } });
  const f = Y.filesReads(w);
  const vols = await f.volumes("nod_old", "Old Mac");
  assert.equal(vols.ok, true);
  assert.equal(vols.answer.fallback, true);
  assert.equal(vols.trouble.title, "Old Mac needs an update");
  assert.equal(await f.recent("nod_old", "Old Mac"), null);
  const polls = () => w.asked.filter(([n]) => n === "files.volumes").length;
  await f.volumes("nod_old", "Old Mac");
  await f.volumes("nod_old", "Old Mac");
  assert.equal(polls(), 1, "the poll does not ask an older machine again");
  await f.volumes("nod_old", "Old Mac", { fresh: true });
  assert.equal(polls(), 2, "Check again asks");
  assert.deepEqual(w.asked.find(([n]) => n === "files.volumes" && n)[1], { node: "nod_old" });
  assert.deepEqual(w.asked.filter(([n]) => n === "files.volumes")[1][1], { node: "nod_old", fresh: true });
});

test("a hub and machine with the reads: typed answers, the kept list, and the latest find only", async () => {
  let release;
  const slow = new Promise((r) => (release = r));
  const w = wire({
    reads: {
      "files.volumes": { ...MAC, volumes: [HOME, SYS, SSD] },
      "files.find": async (args) => {
        if (args.query === "rea") await slow;
        return { query: args.query, hits: [{ path: "/Users/ana/readme.md", name: "readme.md", parent: "/Users/ana", kind: "file", volume_id: "vol:home", thread_id: null, size: 10, modified: 5, score: 9000, name_matches: [0], path_matches: [], via: "index" }], total_matched: 80, path_jump: null, volumes_indexed: ["vol:home"], truncated: false, indexing: false, node: "nod_1", indexed_files: 9, indexed_at: null, ms: 3 };
      },
      "files.recent": { node: "nod_1", threads: [], files: [], ms: 1 },
    },
  });
  const f = Y.filesReads(w);
  const vols = await f.volumes("nod_1", "Studio Mac");
  assert.deepEqual(vols.answer.volumes.map((v) => v.id), ["vol:home", "vol:system", SSD.id]);
  assert.equal(f.kept("nod_1").volumes_rev, 3);
  const first = f.find("nod_1", "Studio Mac", { query: "rea" });
  const second = await f.find("nod_1", "Studio Mac", { query: "readme", volume: "vol:home", hidden: true, fresh: true });
  release();
  assert.equal(await first, null, "an answer to an earlier request is dropped");
  assert.equal(second.answer.hits[0].name, "readme.md");
  assert.equal(X.cutLine(second.answer), "Showing the first 1 of 80.");
  assert.deepEqual(w.asked.find(([n, a]) => n === "files.find" && a.query === "readme")[1], { node: "nod_1", query: "readme", volume: "vol:home", include_hidden: true, fresh: true, limit: 50 });
  const recent = await f.recent("nod_1", "Studio Mac");
  assert.deepEqual(recent, { ok: true, answer: { node: "nod_1", threads: [], files: [] } });
  assert.deepEqual(w.asked.find(([n]) => n === "files.recent")[1], { node: "nod_1", scope: "all", limit: 30 });
});

test("a machine that is away, and a client bug, read as their own troubles", async () => {
  const w = wire({ reads: { "files.volumes": new Error("Studio Mac is away"), "files.find": new Error("the arguments of `files.find`: invalid type"), "files.recent": new Error("the machine answered something else") } });
  const f = Y.filesReads(w);
  const vols = await f.volumes("nod_1", "Studio Mac");
  assert.deepEqual([vols.ok, vols.trouble.kind, vols.trouble.title], [false, "offline", "Studio Mac is offline"]);
  const found = await f.find("nod_1", "Studio Mac", { query: "x" });
  assert.deepEqual([found.ok, found.trouble.kind, found.trouble.retry], [false, "failed", true]);
  assert.deepEqual(w.logged, ["files: the arguments of `files.find`: invalid type"]);
  const recent = await f.recent("nod_1", "Studio Mac");
  assert.equal(recent.trouble.title, "Recent files did not load. Check the connection and try again.");
  assert.deepEqual(w.logged, ["files: the arguments of `files.find`: invalid type", "files: the machine answered something else"], "every refusal answered with the failure line is logged");
});

test("a machine that did not answer in time is not an older machine: Try again, and Locations stay whole", async () => {
  let slow = true;
  const w = wire({
    reads: {
      "files.volumes": () => ({ ...MAC, volumes: [HOME, SYS, SSD] }),
      "files.find": () => {
        if (slow) throw new Error("the machine did not answer");
        return { query: "readme", hits: [], total_matched: 0, path_jump: null, volumes_indexed: ["vol:home"] };
      },
      "files.recent": () => {
        if (slow) throw new Error("the machine did not answer");
        return { node: "nod_1", threads: [], files: [] };
      },
    },
  });
  const f = Y.filesReads(w);
  const found = await f.find("nod_1", "Studio Mac", { query: "readme" });
  assert.deepEqual([found.ok, found.trouble.kind, found.trouble.retry, found.trouble.fallback], [false, "failed", true, false]);
  assert.equal(found.trouble.title, "Go to file did not answer. Check the connection and try again.");
  const recent = await f.recent("nod_1", "Studio Mac");
  assert.deepEqual([recent.ok, recent.trouble.kind], [false, "failed"], "Recent is not dropped as if the machine had none");
  // The next poll asks the hub again and gets every location, not Home alone.
  const vols = await f.volumes("nod_1", "Studio Mac");
  assert.deepEqual([vols.ok, vols.answer.fallback, vols.trouble, vols.answer.volumes.length], [true, undefined, undefined, 3]);
  assert.equal(w.asked.filter(([n]) => n === "files.volumes").length, 1);
  // Try again asks the hub, no "fresh" needed: nothing was remembered.
  slow = false;
  const again = await f.find("nod_1", "Studio Mac", { query: "readme" });
  assert.equal(again.ok, true);
  assert.equal(w.asked.filter(([n]) => n === "files.find").length, 2);
  assert.ok(w.logged.includes("files: the machine did not answer"));
});

test("a typed path while this device is offline says so, never Nothing at that path", async () => {
  const w = wire();
  w.files = async () => {
    throw new Error("offline");
  };
  const f = Y.filesReads(w);
  const got = await f.find("nod_1", "Studio Mac", { query: "/srv" });
  assert.deepEqual([got.ok, got.trouble.kind, got.trouble.title], [false, "offline", "You're offline"]);
  const dropped = wire();
  dropped.files = async () => {
    throw new Error("the line dropped");
  };
  const g = await Y.filesReads(dropped).find("nod_1", "Studio Mac", { query: "~/a" });
  assert.deepEqual([g.ok, g.trouble.title], [false, "Connection dropped"]);
  // A machine away on the typed path's read is offline too.
  const away = wire();
  away.files = async () => {
    throw new Error("Studio Mac is away");
  };
  const h = await Y.filesReads(away).find("nod_1", "Studio Mac", { query: "/srv" });
  assert.deepEqual([h.ok, h.trouble.title], [false, "Studio Mac is offline"]);
});

test("the fallbacks log a refusal they answer with the failure line", async () => {
  const w = wire();
  w.files = async () => {
    throw new Error("the machine answered something else");
  };
  const f = Y.filesReads(w);
  const vols = await f.volumes("nod_1", "Studio Mac");
  assert.deepEqual([vols.ok, vols.trouble.title], [false, "The locations did not load. Check the connection and try again."]);
  await f.find("nod_1", "Studio Mac", { query: "/srv" });
  assert.deepEqual(w.logged, ["files: the machine answered something else", "files: the machine answered something else", "files: the machine answered something else"]);
});

test("Try again does not ask a hub known to lack the reads again on the same line", async () => {
  const w = wire({ tree: { "/srv": "folder", "/Users/ana": "folder" } });
  const f = Y.filesReads(w);
  await f.find("nod_1", "Studio Mac", { query: "/srv" });
  await f.find("nod_1", "Studio Mac", { query: "/srv", fresh: true });
  await f.volumes("nod_1", "Studio Mac", { fresh: true });
  assert.equal(w.asked.filter(([n]) => n === "files.find").length, 1);
  assert.equal(w.asked.filter(([n]) => n === "files.volumes").length, 0);
});

test("a typed path on an older hub keeps the node's status for a drive that is gone or locked", async () => {
  const w = wire({ tree: { "/Volumes/SANDISK": { error: "/Volumes/SANDISK: operation not permitted", failure: { status: "needs_permission", permission_kind: "macos_removable_volumes", permission_subject: "Terminal", hint: "allow it" } } } });
  const f = Y.filesReads(w);
  const got = await f.find("nod_1", "Studio Mac", { query: "/Volumes/SANDISK" });
  assert.deepEqual(got.answer.path_jump, { path: "/Volumes/SANDISK", status: "needs_permission", permission_kind: "macos_removable_volumes", permission_subject: "Terminal", hint: "allow it" });
  assert.deepEqual(Y.readFailureOf({ error: "x", status: "unmounted", volume_id: "vol:a" }), { status: "unmounted", permission_kind: null, permission_subject: null, volume_id: "vol:a", hint: null });
  assert.equal(Y.readFailureOf({ error: "x" }), null, "an older node: error alone");
});

// ------------------------------------------------------------------ what the root and Go to file draw from the answers

test("Recent: the root's six newest files, and Go to file's twelve with the threads' files", () => {
  const file = (n, modified) => ({ path: `/Users/ana/${n}`, name: n, parent: "/Users/ana", kind: "file", volume_id: "vol:home", thread_id: null, size: 1, modified });
  const answer = {
    node: "nod_1",
    files: [file("a", 10), file("b", 30), file("c", null), file("d", 20), { ...file("dir", 99), kind: "folder" }, file("e", 5), file("f", 6), file("g", 7)],
    threads: [{ thread_id: "thr_1", thread_title: "Search rebuild", thread_role: null, project_id: null, project_name: "Pill", folder: "/t/thr_1", last_at: 1, newest_at: 40, total_entries: 3, has_more: false, entries: [{ name: "plan.md", path: "/t/thr_1/plan.md", kind: "file", size: 2, modified: 40, hidden: false }, { name: "out", path: "/t/thr_1/out", kind: "folder", size: 0, modified: 50, hidden: false }] }],
  };
  assert.deepEqual(X.rootRecent(answer).map((f) => f.name), ["b", "d", "a", "g", "f", "e"], "files only, newest first, an undated one last");
  const goto = X.gotoRecent(answer);
  assert.deepEqual(goto.map((r) => r.name), ["plan.md", "b", "d", "a", "g", "f", "e", "c"]);
  assert.deepEqual(goto[0].thread, { id: "thr_1", title: "Search rebuild" });
  assert.equal(X.gotoRecent({ files: Array.from({ length: 20 }, (_, i) => file(`f${i}`, i)), threads: [] }).length, 12);
  assert.equal(X.threadCardLine({ project_name: "Pill", total_entries: 1 }), "Pill, 1 item");
  assert.equal(X.threadCardLine({ project_name: null, total_entries: 2400 }), "2400+ items");
  assert.equal(X.threadCardLine({ project_name: " ", total_entries: 7 }), "7 items");
});

test("Go to file's notes read the volumes list, and Search in leaves out what is not indexed", () => {
  const list = [HOME, SYS, SSD, USB, { ...SSD, id: "vol:b", name: "Backup", index: "partial" }, { id: "vol:c", name: "Broken", path: "/Volumes/Broken", kind: "external", status: "unreadable", index: "off" }];
  assert.deepEqual(X.gotoNotes(list), [
    "Still indexing Projects SSD. Results may be incomplete.",
    "Only part of Backup is indexed.",
    "SANDISK needs access and was not searched.",
    "Broken can't be read and was not searched.",
  ]);
  assert.deepEqual(X.gotoNotes(list, "vol:home"), [], "only the location searched in");
  assert.deepEqual(X.gotoNotes([USB, { ...USB, id: "vol:x", name: "CARD" }]), ["SANDISK and CARD need access and were not searched."]);
  assert.deepEqual(X.searchIn(list).map((v) => v.name), ["Home", "Projects SSD", "Backup"]);
  assert.equal(X.cutLine({ query: "/Users", hits: [], total_matched: 9 }), "", "never on a path query");
  assert.equal(X.cutLine({ query: "a", hits: [1, 2], total_matched: 2 }), "");
});

test("the folder a path query names comes from path_jump, not the first hit", () => {
  assert.deepEqual(X.jumpFolder({ path: "/Users/ana/src/", status: "found", kind: "folder" }), { path: "/Users/ana/src", name: "src" });
  assert.deepEqual(X.jumpFolder({ path: "/Users/ana/src/ma", status: "not_found" }), { path: "/Users/ana/src", name: "src" });
  assert.deepEqual(X.jumpFolder({ path: "C:\\work\\", status: "found", kind: "folder" }), { path: "C:\\work", name: "work" });
  assert.equal(X.jumpFolder(null), null);
});

test("only the latest of numbered requests is taken", () => {
  const seq = X.latestOnly();
  const a = seq.next();
  const b = seq.next();
  assert.deepEqual([seq.isLatest(a), seq.isLatest(b)], [false, true]);
});
