// The widgets' snapshot (`src/platform/widgetSnapshot.ts`, Wave N7b): what the Home Screen and Lock Screen widgets
// draw, built from the device's copy. Its counts and order are the Inbox's, its strings capped and its ids safe; and
// the app's `shortAgo`, which iOS and Android port for the widgets' ages, matches the shared vectors.
//
//   node --test test/widget-snapshot.test.mjs      (in pill/client/app, after `npm ci`)

process.env.TZ = "UTC";

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(readFileSync(resolve(HERE, "../../../mobile/test-vectors/widget-vectors.json"), "utf8"));
const [w, order, launch] = await loadMany(["platform/widgetSnapshot", "shell/threadOrder", "shell/widgetLaunch"]);

const NOW = Date.UTC(2026, 11, 20, 18, 30);
const project = (id, name, extra = {}) => ({ id, name, rank: 0, ...extra });
const ask = (id, title, at, extra = {}) => ({ id, title, thread: `thr_${id}`, raised: { at }, ...extra });

function inputs(over = {}) {
  const threads = new Map([
    ["thr_a1", { id: "thr_a1", project: "prj_pill", role: "rol_w" }],
    ["thr_a2", { id: "thr_a2", project: "prj_site" }],
    ["thr_a3", { id: "thr_a3" }],
  ]);
  return {
    paired: true,
    now: NOW,
    waiting: 4,
    asks: [ask("a1", "Approve the release notes", NOW - 60_000, { project: "prj_pill" }), ask("a2", "Pick a tagline", NOW - 10_000, { blocking: true }), ask("a3", "  Older  ", NOW - 3_600_000)],
    notices: 3,
    threads: [
      { id: "thr_r1", title: "Wave N7b", project: "prj_pill", role: "rol_w", state: "running", running_since: NOW - 720_000 },
      { id: "thr_r2", title: "Home errand", state: "running", running_since: NOW - 60_000 },
      { id: "thr_r3", title: "Site copy", project: "prj_pill", state: "running", running_since: NOW - 5_000 },
      { id: "thr_q1", title: "Waiting", project: "prj_site", state: "queued" },
      { id: "../bad", title: "Unsafe", state: "running" },
    ],
    projects: [project("prj_pill", "pill", { icon: { kind: "glyph", glyph: "code" } }), project("prj_site", "pill.dev site", { icon: { kind: "picture", at: "x" } }), project("prj_old", "Old", { state: "archived" })],
    askThreads: threads,
    projectOf: (a) => a.project || threads.get(a.thread)?.project || "",
    roles: new Map([["rol_w", { id: "rol_w", name: "workhorse" }]]),
    recentProject: null,
    ...over,
  };
}

test("asks: Blocking first, then newest; who asked as the app says it; counts kept as given", () => {
  const s = w.buildWidgetSnapshot(inputs());
  assert.equal(s.v, 1);
  assert.equal(s.paired, true);
  assert.deepEqual(
    s.inbox.asks.map((a) => a.id),
    ["a2", "a1", "a3"],
  );
  assert.deepEqual(s.inbox.asks[1], { id: "a1", title: "Approve the release notes", projectId: "prj_pill", projectName: "pill", projectIcon: "code", roleName: "Workhorse", raisedAt: NOW - 60_000, blocking: false });
  assert.equal(s.inbox.asks[0].roleName, "Hive", "an ask in a project with no role on its thread is Hive's");
  assert.equal(s.inbox.asks[2].title, "Older", "trimmed");
  assert.equal(s.inbox.asks[2].projectId, undefined, "outside any project: no project at all");
  assert.deepEqual([s.inbox.waitingCount, s.inbox.blockingCount, s.inbox.noticesCount], [4, 1, 3]);
});

test("running: by project, then the newest started; queued counted apart; unsafe ids never written", () => {
  const s = w.buildWidgetSnapshot(inputs());
  assert.deepEqual([s.running.runningCount, s.running.queuedCount], [3, 1]);
  assert.deepEqual(s.running.byProject, [
    { projectId: "prj_pill", projectName: "pill", projectIcon: "code", count: 2 },
    { projectId: "", projectName: "Home", count: 1 },
  ]);
  assert.deepEqual(
    s.running.threads.map((t) => [t.id, t.isDiscussion, t.startedAt]),
    [
      ["thr_r3", true, NOW - 5_000],
      ["thr_r2", false, NOW - 60_000],
      ["thr_r1", true, NOW - 720_000],
    ],
  );
  assert.equal(s.running.threads[2].roleName, "Workhorse");
  assert.ok(!JSON.stringify(s).includes("../bad"));
});

test("quick capture: open projects in order, the last one worked in by default, else the first; none: Assistant", () => {
  const s = w.buildWidgetSnapshot(inputs());
  assert.deepEqual(s.capture.projects, [
    { id: "prj_pill", name: "pill", icon: "code" },
    { id: "prj_site", name: "pill.dev site" },
  ]);
  assert.equal(s.capture.defaultProjectId, "prj_pill");
  assert.equal(s.capture.assistantName, "Assistant");
  assert.equal(w.buildWidgetSnapshot(inputs({ recentProject: "prj_site" })).capture.defaultProjectId, "prj_site");
  assert.equal(w.buildWidgetSnapshot(inputs({ recentProject: "prj_old" })).capture.defaultProjectId, "prj_pill", "an archived project is never the default");
  assert.equal(w.buildWidgetSnapshot(inputs({ projects: [] })).capture.defaultProjectId, null);
});

test("caps: strings at 120 with an ellipsis, lists at their most, counts whole and bounded", () => {
  const many = Array.from({ length: 30 }, (_, i) => ask(`m${i}`, "x".repeat(300), NOW - i));
  const s = w.buildWidgetSnapshot(inputs({ asks: many, waiting: 1e9, notices: -4, projects: Array.from({ length: 80 }, (_, i) => project(`prj_${i}`, `P${i}`)) }));
  assert.equal(s.inbox.asks.length, w.WIDGET_ASKS_MOST);
  assert.equal(s.inbox.asks[0].title.length, 120);
  assert.ok(s.inbox.asks[0].title.endsWith("\u2026"));
  assert.equal(s.inbox.waitingCount, 1_000_000);
  assert.equal(s.inbox.noticesCount, 0);
  assert.equal(s.capture.projects.length, w.WIDGET_PROJECTS_MOST);
  assert.ok(JSON.stringify(s).length < 64 * 1024, "well under the apps' 256 KiB limit");
});

test("nothing secret: only the snapshot's own fields, whatever the rows carry", () => {
  const s = w.buildWidgetSnapshot(inputs({ asks: [ask("a1", "T", NOW, { token: "secret-token", body: "message words" })] }));
  const text = JSON.stringify(s);
  assert.ok(!text.includes("secret-token") && !text.includes("message words"));
  assert.deepEqual(Object.keys(s).sort(), ["capture", "inbox", "paired", "redacted", "running", "updatedAt", "v"]);
  assert.equal(s.redacted, false);
});

test("the key leaves out the time written, so the same snapshot is written once", () => {
  const a = w.buildWidgetSnapshot(inputs());
  const b = w.buildWidgetSnapshot(inputs({ now: NOW + 5_000 }));
  assert.notEqual(a.updatedAt, b.updatedAt);
  assert.equal(w.widgetSnapshotKey(a), w.widgetSnapshotKey(b));
});

test("shortAgo: the app's one short clock gives every vector the widgets are held to", () => {
  for (const v of VECTORS.shortAgo) assert.equal(order.shortAgo(v.at, v.now), v.out, `${v.at} at ${v.now}`);
});

test("vectors: every snapshot the natives decode is one this builder could write or a refusal they must make", () => {
  const busy = VECTORS.snapshots.find((x) => x.name === "busy");
  const s = JSON.parse(busy.json);
  assert.equal(s.v, w.WIDGET_SNAPSHOT_VERSION);
  for (const key of ["inbox", "running", "capture"]) assert.ok(s[key], key);
  for (const g of [...s.inbox.asks, ...s.running.threads].map((x) => x.projectIcon).filter(Boolean)) assert.ok(w.WIDGET_GLYPHS.has(g), g);
  assert.equal(w.WIDGET_GLYPHS.size, 22);
});

test("App lock on: counts, times, ids and blocking stay; every title, name, role and glyph is blanked", () => {
  const open = w.buildWidgetSnapshot(inputs());
  const s = w.buildWidgetSnapshot(inputs({ locked: true }));
  assert.equal(s.redacted, true);
  assert.deepEqual(
    [s.inbox.waitingCount, s.inbox.blockingCount, s.inbox.noticesCount, s.running.runningCount, s.running.queuedCount],
    [open.inbox.waitingCount, open.inbox.blockingCount, open.inbox.noticesCount, open.running.runningCount, open.running.queuedCount],
  );
  assert.deepEqual(s.inbox.asks, open.inbox.asks.map((a) => ({ id: a.id, title: "", raisedAt: a.raisedAt, blocking: a.blocking, ...(a.projectId ? { projectId: a.projectId } : {}) })));
  assert.deepEqual(s.running.threads.map((t) => [t.id, t.title, t.isDiscussion, t.startedAt, t.projectName, t.roleName, t.projectIcon]), open.running.threads.map((t) => [t.id, "", t.isDiscussion, t.startedAt, undefined, undefined, undefined]));
  assert.deepEqual(s.running.byProject, open.running.byProject.map((l) => ({ projectId: l.projectId, projectName: "", count: l.count })));
  assert.deepEqual(s.capture.projects, open.capture.projects.map((p) => ({ id: p.id, name: "" })));
  assert.equal(s.capture.defaultProjectId, open.capture.defaultProjectId, "Quick capture still goes where it was set");
  for (const word of ["Approve", "Wave N7b", "pill.dev site", "Workhorse", "Hive", "code"]) assert.ok(!JSON.stringify(s).includes(word), word);
  // The shared vector the natives decode is this shape.
  const v = JSON.parse(VECTORS.snapshots.find((x) => x.name.startsWith("redacted")).json);
  assert.equal(v.redacted, true);
});

/** Timers run by hand: `tick(ms)` moves the clock and runs what is due, in order. */
function clock(start = NOW) {
  let now = start;
  let seq = 0;
  const due = new Map();
  return {
    timers: { set: (fn, ms) => (due.set(++seq, { at: now + ms, fn }), seq), clear: (h) => due.delete(h), now: () => now },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...due].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        due.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

test("publisher: waits 300 ms for the rows to settle, never more than 2 s behind; the same snapshot once", async () => {
  const sent = [];
  const c = clock();
  const p = w.createWidgetPublisher(async (json) => (sent.push(JSON.parse(json)), true), c.timers);
  const base = w.buildWidgetSnapshot(inputs());
  p.changed(base);
  c.tick(299);
  assert.equal(sent.length, 0);
  c.tick(1);
  assert.equal(sent.length, 1);
  p.changed({ ...base, updatedAt: base.updatedAt + 5 });
  c.tick(1_000);
  assert.equal(sent.length, 1, "unchanged but for its time: not written again");
  // A stream of changes every 200 ms: the 2 s cap writes one anyway.
  for (let i = 0; i < 15; i++) {
    p.changed({ ...base, inbox: { ...base.inbox, noticesCount: 10 + i } });
    c.tick(200);
  }
  assert.ok(sent.length >= 2, "written within 2 s of the stream starting");
  assert.ok(sent.length <= 3);
});

test("publisher: going to the back writes at once, stamped now, even when nothing changed (the widgets' heartbeat)", async () => {
  const sent = [];
  const c = clock();
  const p = w.createWidgetPublisher(async (json) => (sent.push(JSON.parse(json)), true), c.timers);
  const base = w.buildWidgetSnapshot(inputs());
  p.changed(base);
  c.tick(300);
  assert.equal(sent.length, 1);
  c.tick(60_000);
  p.away();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].updatedAt, c.timers.now());
  assert.ok(sent[1].updatedAt > sent[0].updatedAt);
  p.changed(base);
  p.away();
  assert.equal(sent.length, 3, "a held change goes now, not 300 ms later");
  c.tick(5_000);
  assert.equal(sent.length, 3, "and is not written again by its timer");
});

test("links open one screen each: a task with an outcome its item, without one its project's Inbox; never a dictation", async () => {
  const links = (await loadMany(["platform/deepLink"]))[0];
  const route = (raw) => {
    const t = links.parseDeepLink(raw);
    return t ? launch.linkRoute(t, links.hashFor(t)) : null;
  };
  assert.deepEqual(route("pill://task/itm_1?outcome=out_1"), { to: "hash", hash: "#/o/out_1/i/itm_1" });
  assert.deepEqual(route("pill://task/itm_1?outcome=out_1&project=prj_1"), { to: "hash", hash: "#/p/prj_1/o/out_1/i/itm_1" });
  assert.deepEqual(route("pill://task/itm_1"), { to: "needs", project: null });
  assert.deepEqual(route("pill://task/itm_1?project=prj_1"), { to: "needs", project: "prj_1" });
  assert.deepEqual(route("pill://new?project=prj_1"), { to: "hash", hash: "#/p/prj_1/new" });
  // A bare `pill://dictate` is no link at all: a widget's Dictate is a trusted native handoff (`pill://intent/dictate`).
  assert.equal(links.parseDeepLink("pill://dictate"), null);
  assert.equal(links.parseDeepLink("pill://dictate?project=prj_1"), null);
  assert.equal(route("pill://dictate"), null);
  assert.equal(launch.linkRoute({ kind: "share" }, null), null);
  // An In-app chat's own address wins as it always has (`inAppHashOf`).
  assert.deepEqual(launch.linkRoute({ kind: "thread", id: "thr_1" }, "#/in-app"), { to: "hash", hash: "#/in-app" });
});

test("no link presses a mic: the DOM-polling Dictate clicker is gone, and the shell's opener starts no dictation", () => {
  for (const gone of ["startDictationWhenReady", "COMPOSER_MIC", "DICTATE_WAIT_MS", "DictateWait"]) assert.equal(launch[gone], undefined, gone);
  const src = readFileSync(new URL("../src/shell/widgetLaunch.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /startDictationWhenReady|COMPOSER_MIC|DICTATE_WAIT_MS|\.click\(\)|querySelector/);
  const shell = readFileSync(new URL("../src/shell/BridgeRuntime.tsx", import.meta.url), "utf8");
  const opener = shell.match(/function openTarget\(t: DeepLinkTarget\) \{\n([\s\S]*?)\n\}\n/)?.[1];
  assert.ok(opener, "the shell's link opener is found");
  assert.doesNotMatch(opener, /dictat|queueDictationStart/i);
});

test("sign-out is final: once ended, nothing held is written, not by a timer, a change or going to the back", async () => {
  const sent = [];
  const c = clock();
  const p = w.createWidgetPublisher(async (json) => (sent.push(json), true), c.timers);
  const base = w.buildWidgetSnapshot(inputs());
  p.changed(base);
  c.tick(300);
  assert.equal(sent.length, 1);
  p.changed({ ...base, inbox: { ...base.inbox, noticesCount: 9 } });
  p.end();
  c.tick(5_000);
  p.away();
  p.changed({ ...base, inbox: { ...base.inbox, noticesCount: 10 } });
  c.tick(5_000);
  p.flush();
  assert.equal(sent.length, 1, "zero writes after the clear");
});

test("the native bridge's clear is final for the page: later syncs are refused without reaching the app", async () => {
  const [native] = await loadMany(["platform/native"]);
  const calls = [];
  const plugin = {
    widgetsSync: async (a) => (calls.push(["sync", a.snapshot]), { ok: true }),
    widgetsClear: async () => (calls.push(["clear"]), { ok: true }),
  };
  const bridge = native.createNativeBridge("ios", plugin);
  assert.equal(await bridge.widgets.sync("{\"v\":1}"), true);
  assert.equal(await bridge.widgets.clear(), true);
  assert.equal(await bridge.widgets.sync("{\"v\":1}"), false);
  assert.deepEqual(calls.map((c) => c[0]), ["sync", "clear"]);
});
