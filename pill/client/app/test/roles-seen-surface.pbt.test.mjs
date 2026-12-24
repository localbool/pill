// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of the app's pure counts and layout rules, the
// real modules through the app's own TypeScript (`ts.mjs`): how full each role is and how its At once steps
// (`roles/capacity.ts`, `settings/atOnce.ts`), what the member has read (`seen.ts`), and where a deliverable's surface
// and the thread's side region stand (`deliverables/surfaceModel.ts`, `thread/sidePanel.ts`). Each rule holds for
// every input drawn; a failure shrinks to a minimal one and prints a `PBT_REPLAY=tpbt2_…` command. `npm run test:pbt`.

import assert from "node:assert/strict";

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";

import { load, loadMany } from "./ts.mjs";

const C = await load("roles/capacity");
const A = await load("settings/atOnce");
const S = await load("seen", {
  "./sync": "const send = () => ({}), status = () => null, usePicks = () => () => ({ keys: [], picked: {} }), useRows = () => () => [];",
  "./ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
});
const [M, P] = await loadMany(["deliverables/surfaceModel", "thread/sidePanel"]);
const { BESIDE } = await load("thread/lineage");

// ─────────────────────────────────────────────────────────────────────────────────────── roles/capacity

const ROLES = ["r1", "r2", "r3"];
const role = gen.record({
  id: gen.constantFrom(...ROLES),
  at_once: gen.oneOf(gen.constantFrom(undefined, null, 0, -1, "3", 2.5), gen.int({ min: 1, max: 4 })),
  hive: gen.bool(),
});
const roles = gen.array(role, { maxLength: 3 }).map((rs) => {
  // One row a role, as the record keeps them.
  const seen = new Set();
  return rs.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => ({ id: r.id, at_once: r.at_once, project_role: r.hive ? "hive" : "worker" }));
});
const threads = gen.array(
  gen.record({ state: gen.constantFrom("running", "asleep", "queued"), role: gen.constantFrom(...ROLES, "r9"), by: gen.constantFrom("member", "agent", null) }),
  { maxLength: 8 },
).map((ts) => ts.map((t) => ({ state: t.state, role: t.role, turn_by: t.by ? { kind: t.by } : null })));
const queue = gen.array(gen.record({ kind: gen.constantFrom("role", "slot"), role: gen.constantFrom(...ROLES, "r9") }), { maxLength: 6 }).map((q) => q.map((e) => ({ waits_for: { kind: e.kind, role: e.role } })));

propTest(
  "roleLoads: what runs counts as the hub counts it (a member's own turn with Hive never), full exactly at the limit, waits counted",
  property(roles, threads, queue, (rs, ts, q, cx) => {
    const loads = C.roleLoads(rs, ts, q);
    assert.deepEqual([...loads.keys()].sort(), rs.map((r) => r.id).sort(), "one load a role, only these roles");
    for (const r of rs) {
      const l = loads.get(r.id);
      const atOnce = typeof r.at_once === "number" && r.at_once >= 1 ? r.at_once : null;
      assert.equal(l.atOnce, atOnce, "a limit is a number from one up, else none");
      const used = ts.filter((t) => t.state === "running" && t.role === r.id && !(r.project_role === "hive" && t.turn_by?.kind === "member")).length;
      assert.equal(l.used, used, "used: its running threads, a member's own Hive turn left out");
      assert.equal(l.waiting, q.filter((e) => e.waits_for.kind === "role" && e.waits_for.role === r.id).length, "waits for its room");
      assert.equal(l.full, l.atOnce !== null && l.used >= l.atOnce, "full === (atOnce !== null && used >= atOnce)");
      const f = C.fill(l);
      if (l.atOnce === null) assert.equal(f, null);
      else assert.ok(f >= 0 && f <= 1, `fill ${f} within 0..1`);
      cx.collect(l.full ? "full" : "room");
    }
    const st = C.starved(rs, loads, (r) => r.id.toUpperCase());
    assert.equal(st.waiting, [...loads.values()].reduce((n, l) => n + l.waiting, 0), "every wait counted once");
    const lines = st.title ? st.title.split("\n") : [];
    assert.equal(lines.length, rs.filter((r) => loads.get(r.id).waiting > 0).length, "one line a starved role, none for a full one with nothing waiting");
    assert.ok(!/undefined|null|NaN/.test(st.title + st.said), "words, never a missing value");
  }),
);

propTest(
  "stepUpFromNoLimit/keyStepsUp: a step up from no limit never cuts a busy role short; only up keys step from it",
  property(gen.int({ min: -3, max: 1200 }), gen.int({ min: -3, max: 1200 }), gen.constantFrom("ArrowUp", "PageUp", "ArrowDown", "PageDown", "Home", "End", "a", undefined), (a, b, key) => {
    const n = C.stepUpFromNoLimit(a);
    assert.ok(Number.isInteger(n) && n >= 1 && n > Math.max(0, a) - 1 && n === Math.max(0, a) + 1);
    if (a <= b) assert.ok(C.stepUpFromNoLimit(a) <= C.stepUpFromNoLimit(b), "monotone");
    assert.equal(C.keyStepsUp(key), key === "ArrowUp" || key === "PageUp");
  }),
);

// ─────────────────────────────────────────────────────────────────────────────────────── settings/atOnce

propTest(
  "keptNumber/stepOf/steppedFrom: a kept At once is a whole number from 1 to 999; a step moves it by 1 or 10 and keeps it there",
  property(
    gen.oneOf(gen.int({ min: -5, max: 1005 }).map(String), gen.constantFrom("", " 7 ", "1e2", "0x10", "3.5", "+4", "007", "abc")),
    gen.int({ min: -20, max: 1020 }),
    gen.constantFrom("increment-press", "decrement-press", "step-key", "input", "clear"),
    gen.record({ key: gen.constantFrom("ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "x"), shiftKey: gen.bool() }),
    (raw, kept, reason, ev) => {
      const n = A.keptNumber(raw);
      if (n !== null) assert.ok(Number.isInteger(n) && n >= A.AT_ONCE_MIN && n <= A.AT_ONCE_MAX, `keptNumber(${JSON.stringify(raw)}) = ${n}`);
      if (/^\s*\d+\s*$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 999) assert.equal(n, Number(raw), "a whole number typed is kept as it is");
      const step = A.stepOf(reason, ev);
      assert.ok([0, 1, -1, 10, -10].includes(step), `step ${step}`);
      if (ev.key === "Home" || ev.key === "End") assert.ok(reason !== "step-key" || step === 0, "Home and End never jump to 1 or 999");
      if (reason !== "increment-press" && reason !== "decrement-press" && reason !== "step-key") assert.equal(step, 0);
      const to = A.steppedFrom(kept, step);
      assert.ok(to >= A.AT_ONCE_MIN && to <= A.AT_ONCE_MAX, `steppedFrom(${kept}, ${step}) = ${to}`);
      if (kept >= A.AT_ONCE_MIN && kept <= A.AT_ONCE_MAX && step === 0) assert.equal(to, kept, "no step, no move");
      if (kept + step >= A.AT_ONCE_MIN && kept + step <= A.AT_ONCE_MAX) assert.equal(to, kept + step, "within the bounds, moved by the step");
    },
  ),
);

// ─────────────────────────────────────────────────────────────────────────────────────────────── seen.ts

const t = gen.int({ min: 0, max: 20 });
const mark = gen.record({ line: t, ended: t });
const threadRow = gen.record({ state: gen.constantFrom("running", "asleep", "queued"), turn: gen.constantFrom(null, "tu_1"), last_at: t, at: t }).map((r) => ({ state: r.state, turn: r.turn, last_at: r.last_at, last_turn: { at: r.at } }));
const WEIGHT = { read: 0, running: 1, "running-new": 2, new: 3 };

propTest(
  "markOf: never below its floor (this device's start, the hub's mark) nor its own, and a later mark never reads less",
  property(t, gen.option(t), gen.option(mark), t, (base, hub, own, more) => {
    const m = S.markOf(base, hub ?? undefined, own ?? undefined);
    const floor = Math.max(base, hub ?? 0);
    assert.equal(m.line, Math.max(floor, own?.line ?? 0));
    assert.equal(m.ended, Math.max(floor, own?.ended ?? 0));
    const later = S.markOf(base, Math.max(hub ?? 0, more), own ?? undefined);
    assert.ok(later.line >= m.line && later.ended >= m.ended, "a later hub mark merges up, never down");
  }),
);

propTest(
  "readingOf: on screen it is read; running it is running or running-new; a later mark never reads heavier",
  property(threadRow, mark, t, gen.bool(), (row, m, more, onScreen, cx) => {
    const r = S.readingOf(row, m, onScreen);
    cx.collect(r);
    if (onScreen) return assert.equal(r, "read");
    if (S.runningOf(row)) assert.ok(r === "running" || r === "running-new");
    else assert.ok(r === "read" || r === "new");
    const later = S.readingOf(row, { line: m.line + more, ended: m.ended + more }, false);
    assert.ok(WEIGHT[later] <= WEIGHT[r], `${r} read again later as ${later}`);
  }),
);

propTest(
  "hubSeenAt: one mark a thread, the latest of its keys; keys with no thread named are left out",
  property(gen.array(gen.tuple(gen.constantFrom("mem_a:thread:t1", "mem_b:thread:t1", "mem_a:thread:t2", "mem_a:list:needs_you", "mem_a:thread:"), t), { maxLength: 6 }), (pairs) => {
    const keys = pairs.map(([k]) => k);
    const picked = Object.fromEntries(pairs.map(([k, at]) => [k, { at }]));
    const got = S.hubSeenAt({ keys, picked });
    for (const [id, at] of got) {
      assert.ok(id === "t1" || id === "t2", `a thread named: ${id}`);
      const mine = keys.filter((k) => k.endsWith(`:thread:${id}`)).map((k) => picked[k].at);
      assert.equal(at, Math.max(0, ...mine), "the latest of its keys");
    }
    assert.ok(!got.has(""), "a key naming no thread is no thread's");
  }),
);

propTest(
  "hiddenThreadsReading: only threads not drawn weigh it, the heaviest wins, and nothing hidden is nothing",
  property(gen.array(gen.constantFrom("read", "running", "running-new", "new"), { minLength: 0, maxLength: 6 }), gen.int({ min: 0, max: 6 }), (readings, shownN) => {
    const keys = readings.map((_, i) => `t${i}`);
    const shown = keys.slice(0, shownN);
    const picked = Object.fromEntries(keys.map((k) => [k, { id: k }]));
    const got = S.hiddenThreadsReading(keys, shown, picked, (id) => readings[Number(id.slice(1))]);
    const hidden = readings.slice(shownN);
    if (keys.length <= shown.length) return assert.equal(got, null);
    if (hidden.includes("new")) assert.equal(got, "new");
    else if (hidden.includes("running-new")) assert.equal(got, "running-new");
    else assert.equal(got, null);
  }),
);

propTest(
  "madeAt: when a row reached the list, its surfaced revision, else its made revision, else its revision, else 0, as a number",
  property(gen.option(t), gen.option(t), gen.option(t), (surfaced, created, rev) => {
    const row = { ...(surfaced === null ? {} : { surfaced_rev: surfaced }), ...(created === null ? {} : { created_rev: created }), ...(rev === null ? {} : { rev }) };
    assert.equal(S.madeAt(row), surfaced ?? created ?? rev ?? 0);
    // A notice, or an ask an older hub wrote, has no surfaced revision: as it was made.
    if (surfaced === null) assert.equal(S.madeAt(row), created ?? rev ?? 0);
  }),
);

propTest(
  "unread: an ask brought back to the member after their last look is unread, however long before it was made",
  property(t, t, t, gen.bool(), (created, before, more, legacy) => {
    const surfaced = created + more;
    const row = { created_rev: created, rev: surfaced, ...(legacy ? {} : { surfaced_rev: surfaced }) };
    const seen = { mark: () => before, seen: () => before, look: () => {} };
    const at = legacy ? created : surfaced;
    assert.equal(S.unread(seen, "needs_you", row, null), at > before);
    if (!legacy && created <= before && surfaced > before) assert.equal(S.unread(seen, "needs_you", row, null), true, "re-surfaced: new again");
  }),
);

// ─────────────────────────────────────────────────────────────────────────── surfaceModel & sidePanel

const PLACEMENTS = ["inline", "panel", "fullpage", "compare", "mobile"];
const width = gen.oneOf(gen.int({ min: 0, max: 2400 }), gen.constantFrom(359, 360, 719, 720, 899, 900, 1023, 1024, 1099, 1100, 1139, 1140));

propTest(
  "barModel/placementChoices: three slots, each item once and in one slot only; a card has no bar; a phone no placement toggle",
  property(gen.constantFrom(...PLACEMENTS), (p) => {
    const b = M.barModel(p);
    assert.equal(new Set(b.left).size, b.left.length, "left: each item once");
    assert.equal(new Set(b.right).size, b.right.length, "right: each item once");
    assert.deepEqual(b.left.filter((x) => b.right.includes(x)), [], "no item in both slots");
    if (!b.bar) assert.deepEqual([b.left, b.right], [[], []], "no bar, nothing in it");
    assert.equal(b.bar, p !== "inline");
    assert.equal(b.center, p === "mobile" ? "bottom" : "tools");
    const choices = M.placementChoices(p);
    if (p === "mobile") assert.deepEqual(choices, []);
    else assert.deepEqual([...choices].sort(), ["fullpage", "panel"]);
    assert.ok(M.regionsOf(p).includes("body"), "the body always");
  }),
);

propTest(
  "compareLayout/defaultNotesOpen: wider never takes side by side away or closes Notes; notes there never close it",
  property(width, width, gen.bool(), (a, b, hasNotes) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    assert.ok(!(M.compareLayout(lo) === "side" && M.compareLayout(hi) === "toggle"), "side by side stays side by side wider");
    assert.ok(!M.defaultNotesOpen(lo, hasNotes) || M.defaultNotesOpen(hi, hasNotes), "open stays open wider");
    assert.ok(!M.defaultNotesOpen(a, false) || M.defaultNotesOpen(a, true), "notes to show never close it");
    if (a < M.NOTES_RAIL_MIN) assert.equal(M.defaultNotesOpen(a, true), false, "no rail under its width");
  }),
);

propTest(
  "panelWidth: 360 to 720, never leaving the pane under 420 where the host has room, and a wider ask never narrower",
  property(gen.oneOf(gen.int({ min: -100, max: 2000 }), gen.constantFrom(NaN, Infinity, -Infinity)), gen.oneOf(gen.int({ min: -10, max: 2400 }), gen.constantFrom(0, 779, 780, 1139, 1140)), gen.int({ min: 0, max: 400 }), (want, host, more) => {
    const F = P.FILE_PANEL;
    const w = P.panelWidth(want, host);
    assert.ok(Number.isInteger(w) && w >= F.least && w <= F.most, `panelWidth(${want}, ${host}) = ${w}`);
    if (host >= F.least + F.paneLeast) assert.ok(host - w >= F.paneLeast, `the pane keeps ${host - w}px`);
    if (Number.isFinite(want)) assert.ok(P.panelWidth(want + more, host) >= w, "monotone in what is asked");
    else assert.equal(w, P.panelWidth(F.default, host), "an unreadable ask is the default");
  }),
);

propTest(
  "sideShows/fileMode/searchMode: one thing in the side region, the file first; beside only from 900px and never on a phone",
  property(gen.bool(), gen.option(gen.bool()), gen.constantFrom("closed", "open", "pinned"), width, gen.bool(), (fileOpen, search, lineage, host, phone) => {
    const shows = P.sideShows({ fileOpen, search: search ?? undefined, lineage });
    if (fileOpen) assert.equal(shows, "file");
    else if (search) assert.equal(shows, "search");
    else assert.equal(shows, lineage === "closed" ? "none" : "lineage");
    assert.equal(P.fileMode(host, phone), !phone && host >= BESIDE ? "beside" : "over");
    assert.equal(P.searchMode(host, phone), phone ? "sheet" : host >= BESIDE ? "beside" : "over");
  }),
);
