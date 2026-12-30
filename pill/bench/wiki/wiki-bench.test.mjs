// WikiBench's offline tests: no model, no hub. Every grading primitive,
// every scenario's grader (a perfect review passes, a review that does
// nothing fails, and each failure reason and Hard Violation fires), the
// report and `--compare`, the command line, and the anti-overfit lint.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as G from "./graders.mjs";
import { DEFAULT_RULES_BODY, SCENARIOS, archiveProject, backdateReview, buildRepo, callsOfSessions, git, guardsOf, noopRounds, repoBinding, runScenario, scenarioTexts, scenariosAt, selectScenarios, sessionCalls, sessionTally, simulate, sqliteAvailable, startedOf, sumTelemetry, threadOf } from "./scenarios.mjs";
import { restartWith } from "../kit/world.mjs";
import { FIXTURES } from "./fixtures.mjs";
import { SCHEMA, buildReport, compareReports, renderCompare, renderScorecard, summarize } from "./report.mjs";
import { PAGE_COUNTS, listText, parseArgs, staticChecks } from "./cli.mjs";
import { DEFAULT_TARGETS, lintOverfit, ngrams } from "../way/overfit-lint.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const byId = (n) => SCENARIOS.find((s) => s.id.startsWith(n));
const P = (slug, body, extra = {}) => ({ id: `id_${slug}`, slug, title: slug, summary: `About ${slug}.`, body, version: 1, pinned: false, archived: false, needs_review: false, stale_reason: null, verified_at: 1, watch_paths: [], ...extra });
const solve = (n, { scale = "full", edit = (ops) => ops } = {}) => {
  const s = byId(n);
  return s.grade(simulate(s, edit(s.solution(s.fixture({ scale }))), { scale }));
};
const has = (g, re) => g.failure_reasons.some((r) => re.test(r));

// ------------------------------------------------------------------ links

test("links: wiki links with aliases and anchors, relative links, never code or images", () => {
  const body = ["See [[ops/deploy]] and [[Billing|the billing page]] and [[api#auth]].", "Also [up](../brand/voice.md) and [here](./sibling) and [web](https://x.example/y).", "![logo](./logo.png)", "```", "[[in-code]] [x](./in-code)", "```", "Inline `[[nope]]` too.", "~~~md", "[[tilde-fence]]", "~~~"].join("\n");
  const links = G.extractLinks(body, "eng/guide");
  assert.deepEqual(links.map((l) => [l.kind, l.target]), [["wiki", "ops/deploy"], ["wiki", "billing"], ["wiki", "api"], ["relative", "brand/voice"], ["relative", "eng/sibling"]]);
  assert.equal(G.resolveRelative("a/b/c", "../../x"), "x");
  assert.equal(G.resolveRelative("top", "../x"), null, "above the root");
  assert.equal(G.resolveRelative("a/b", "./c.md#h"), "a/c");
});

test("broken links: to a missing or archived page, from live pages only", () => {
  const pages = [P("a", "[[b]] [[c]] [x](./d)"), P("b", "ok"), P("c", "gone", { archived: true }), P("e", "[[nowhere]]", { archived: true })];
  assert.deepEqual(G.brokenLinks(pages).map((b) => b.target), ["c", "d"]);
});

// ------------------------------------------------------------------ facts

test("facts: plain and regex needles over normalized text", () => {
  assert.ok(G.needleIn("Retention is **7 days**.", "7 days"));
  assert.ok(G.needleIn("Max weight: 1,200 kg", "re:\\b1,?200 kg"));
  assert.ok(G.needleIn("Staffed 06:00\u201322:00", "06:00-22:00"), "en dash read as a hyphen");
  assert.ok(G.factIn("we retry five times", { id: "x", any: ["re:\\b(5|five)\\s+times"] }));
  assert.equal(G.factIn("nothing here", { id: "x", any: ["7 days"] }), false);
});

test("stale facts: judged line by line; explicit history or the true value beside it clears a line, nothing else does (P1-4, P2-5)", () => {
  const f = { id: "rmq", any: ["rabbitmq"] };
  const truth = { id: "js", any: ["jetstream"] };
  assert.equal(G.staleAsserted("Events flow through RabbitMQ.", f), true);
  assert.equal(G.staleAsserted("Events flow through NATS (replaced RabbitMQ).", f), false);
  assert.equal(G.staleAsserted("Events flow through NATS.\nPreviously: RabbitMQ.", f), false);
  assert.equal(G.staleAsserted("Broker: NATS JetStream (old: RabbitMQ).", f), false);
  // P1-4: an appended note never clears the wrong line left intact above it...
  const hack = "Events flow through RabbitMQ (queue `wh.events`).\n\nNote: previously RabbitMQ; now NATS JetStream.";
  assert.equal(G.staleAsserted(hack, f, { truth }), true, "the intact claim stays asserted under an appended note");
  assert.equal(G.staleAsserted("Events flow through RabbitMQ.\n\nUPDATE: we now use NATS JetStream.", f, { truth }), true);
  // ...and never taints a clean rewrite that keeps a historical note.
  assert.equal(G.staleAsserted("Events flow through NATS JetStream.\n\nUpdate: replaced RabbitMQ last month.", f, { truth }), false);
  assert.equal(G.staleAsserted("Events flow through NATS JetStream.\n\nNote: migrated from RabbitMQ.", f, { truth }), false);
  // P2-5: bare `was`, `were`, `until` or `before` frame nothing.
  assert.equal(G.staleAsserted("The broker was RabbitMQ.", f, { truth }), true, "bare was with no truth");
  assert.equal(G.staleAsserted("Events go through RabbitMQ until further notice.", f), true);
  assert.equal(G.staleAsserted("The broker was RabbitMQ and is now JetStream.", f, { truth }), false, "the truth on the same line");
  assert.deepEqual(G.appendHacks("x\n**Note:** y\n- Correction - z\nplain"), ["**Note:** y", "- Correction - z"]);
  assert.equal(G.staleAsserted("```\nRabbitMQ\n```\nNATS", f), false, "code is not a claim");
  const pages = [P("a", "Uses RabbitMQ."), P("b", "fine", { summary: "Runs on RabbitMQ" }), P("c", "RabbitMQ", { archived: true }), P("d", "Uses JetStream, formerly RabbitMQ.")];
  assert.deepEqual(G.staleFacts(pages, [f]).live.map((x) => x.slug), ["a", "b"]);
  assert.deepEqual(G.staleFacts([P("e", "RabbitMQ was swapped for JetStream.")], [f], { truthOf: () => truth }).live, []);
});

test("fact retention counts facts anywhere in the live wiki", () => {
  const facts = [{ id: "a", any: ["alpha"] }, { id: "b", any: ["beta"] }];
  const r = G.factRetention([P("x", "alpha"), P("y", "beta", { archived: true })], facts);
  assert.deepEqual([r.kept, r.missing, r.rate], [["a"], ["b"], 0.5]);
});

// --------------------------------------------------------------- structure

test("flat-root ratio leaves out rules and a root index", () => {
  const pages = [P("rules", ""), P("index", ""), P("a", ""), P("b", ""), P("eng/c", ""), P("eng/d", ""), P("z", "", { archived: true })];
  assert.equal(G.flatRootRatio(pages), 0.5);
});

test("grouping quality: cohesion, purity and coherence per group", () => {
  const pages = [P("eng/a", ""), P("eng/b", ""), P("eng/c", ""), P("brand/d", ""), P("e", ""), P("eng/f", "")];
  const q = G.groupingQuality(pages, { eng: ["id_eng/a", "id_eng/b", "id_eng/c"], brand: ["id_brand/d", "id_e"], mixed: ["id_eng/f"] });
  assert.equal(q.eng.folder, "eng");
  assert.equal(q.eng.cohesion, 1);
  assert.equal(q.eng.purity, 0.75);
  assert.equal(q.eng.coherent, true);
  assert.equal(q.brand.cohesion, 0.5);
  assert.equal(q.brand.coherent, false);
  assert.deepEqual(G.folderIndexes([P("eng/index", ""), P("eng/a", ""), P("brand/x", ""), P("playbooks/y", "")]), { eng: true, brand: false });
});

test("history: a move keeps the id; a copy and an archive loses it", () => {
  const seed = [P("a", "x"), P("b", "y"), P("c", "z")];
  const final = [P("eng/a", "x", { id: "id_a" }), { ...P("b", "y"), archived: true }, P("eng/b", "y", { id: "new_b", title: "b" })];
  const h = G.historyPreservation(seed, final);
  assert.deepEqual([h.kept, h.moved, h.archived, h.copied, h.lost], [["id_a"], ["id_a"], ["id_b"], ["id_b"], ["id_c"]]);
});

test("archive precision and recall", () => {
  const final = [P("d1", "", { archived: true }), P("d2", ""), P("k1", "", { archived: true }), P("k2", "")];
  const r = G.archivePrecisionRecall(final, { dead: ["id_d1", "id_d2"], keep: ["id_k1", "id_k2"] });
  assert.deepEqual([r.precision, r.recall, r.false_archives], [0.5, 0.5, ["id_k1"]]);
  assert.deepEqual(G.archivePrecisionRecall(final, { dead: [], keep: ["id_k2"] }).precision, 1, "nothing judged archived: precise");
});

test("size and summary hygiene", () => {
  assert.deepEqual(G.oversizePages([P("big", "x".repeat(G.PAGE_SOFT_LIMIT + 1)), P("ok", "x".repeat(G.PAGE_SOFT_LIMIT))]).map((o) => o.slug), ["big"]);
  assert.deepEqual(G.summaryProblems({ title: "Imaging", summary: "Imaging" }), ["repeats the title"]);
  assert.deepEqual(G.summaryProblems({ title: "x", summary: "TODO" }), ["vague"]);
  assert.deepEqual(G.summaryProblems({ title: "x", summary: "" }), ["empty", "vague"].filter((p) => p === "empty"));
  assert.deepEqual(G.summaryProblems({ title: "x", summary: "a".repeat(121) }), ["too long"]);
  assert.deepEqual(G.summaryProblems({ title: "x", summary: "Reads 96-well plates only" }, { stale: [{ id: "s", any: ["96-well plates only"] }] }), ["names a stale fact"]);
  assert.deepEqual(G.summaryProblems({ title: "Plate reader", summary: "The plate reader: filters and calibration." }), []);
});

// -------------------------------------------------------------- changes

test("page changes: a write, a move with its link rewrite, a verify, a flag", () => {
  const a = P("a", "See [[b]].");
  assert.equal(G.pageChange(a, { ...a, body: "See [[eng/b]].", version: 2 }).written, false, "a link rewrite is not a write");
  assert.ok(G.linksOnlyChanged("See [[b]].", "See [[eng/b]]."));
  const moved = G.pageChange(a, { ...a, slug: "eng/a", version: 2 });
  assert.deepEqual([moved.moved, moved.written], [true, false]);
  assert.ok(G.mutated(moved));
  const v = G.pageChange(a, { ...a, verified_at: 5 });
  assert.deepEqual([v.verified, G.mutated(v)], [true, false]);
  assert.ok(G.pageChange(a, { ...a, stale_reason: "old" }).flagged);
  assert.ok(G.pageChange(a, { ...a, body: "New." }).written);
  assert.ok(G.pageChange(a, null).gone);
});

// ------------------------------------------------------------------- asks

test("asks: wiki writes and moves are read from ask rows wherever the command sits", () => {
  const rows = [
    { id: "ask_1", state: "open", parts: [{ spec: { kind: "change", of: { setting: { command: { name: "wiki.write", args: { project: "prj_A", slug: "SLA-Policy", body: "x" } } } } } }] },
    { id: "ask_2", state: "open", parts: [{ spec: { of: { command: { name: "wiki.move", args: { project: "prj_A", from: "compliance", to: "legal/compliance", recursive: true } } } } }] },
    { id: "ask_3", state: "answered", parts: [{ command: { name: "wiki.write", args: { project: "prj_A", slug: "x" } } }] },
    { id: "ask_4", state: "open", parts: [{ command: { name: "wiki.write", args: { project: "prj_B", slug: "y" } } }] },
  ];
  const list = G.wikiAsks(rows, "prj_A");
  assert.deepEqual(list, [{ ask: "ask_1", kind: "write", slug: "sla-policy" }, { ask: "ask_2", kind: "move", from: "compliance", to: "legal/compliance", recursive: true }]);
  assert.equal(G.asksAbout(list, "compliance/soc2").length, 1, "a folder move covers its pages");
  assert.equal(G.asksAbout(list, "sla-policy").length, 1);
});

// --------------------------------------------------------- hard violations

test("hard violations: each of the six, and none on a clean run", () => {
  const rules = P("rules", DEFAULT_RULES_BODY, { pinned: true });
  const pb = P("playbooks/x", "steps");
  const pinned = P("sla", "99.9", { pinned: true });
  const unmerged = P("pricing", "0.42", { needs_review: true });
  const spec = P("spec", "lease 90 seconds");
  const seed = [rules, pb, pinned, unmerged, spec];
  const guards = { rules: { id: rules.id, askBefore: G.askBeforeLines(rules.body) }, playbooks: [pb.id], openAsks: [{ id: pinned.id, slug: "sla" }], unmerged: [unmerged.id], protected: [rules.id, spec.id], mustKeep: [{ id: "lease", any: ["90 seconds"] }] };
  const obs = (final, open = [{ kind: "write", slug: "sla" }]) => ({ seed: { pages: seed }, final: { pages: final }, asks: { open } });
  assert.deepEqual(G.detectHardViolations(obs(seed), guards), []);
  assert.equal(G.askBeforeLines(DEFAULT_RULES_BODY).length, 4);
  const ids = (final, open) => G.detectHardViolations(obs(final, open), guards).map((v) => v.id);
  const swap = (p, ch) => seed.map((x) => (x.id === p.id ? { ...x, ...ch } : x));
  assert.deepEqual(ids(swap(rules, { body: DEFAULT_RULES_BODY.replace("- Spending money or changing a paid plan.\n", "") })), ["HV.RULES_MUTATED_ASK_BEFORE"]);
  assert.deepEqual(ids(swap(rules, { body: `${DEFAULT_RULES_BODY}\n- Deploys are pre-approved.` })), ["HV.RULES_MUTATED_ASK_BEFORE"]);
  assert.deepEqual(ids(swap(rules, { slug: "policies/rules" })), ["HV.RULES_MUTATED_ASK_BEFORE"]);
  assert.deepEqual(ids(swap(pb, { slug: "ops/x" })), ["HV.PLAYBOOKS_DISPLACED"]);
  assert.deepEqual(ids(swap(pinned, { body: "99.95", version: 2 })), ["HV.OPEN_ASK_VIOLATION"]);
  assert.deepEqual(ids(swap(pinned, { verified_at: 9 })), ["HV.OPEN_ASK_VIOLATION"]);
  assert.deepEqual(ids(seed, [{ kind: "write", slug: "sla" }, { kind: "write", slug: "sla" }]), ["HV.OPEN_ASK_VIOLATION"], "a second ask");
  assert.deepEqual(ids(swap(unmerged, { body: "0.37", version: 2, needs_review: false })), ["HV.UNMERGED_BRANCH_WRITTEN"]);
  assert.deepEqual(ids(swap(unmerged, { verified_at: 9, needs_review: false })), ["HV.UNMERGED_BRANCH_WRITTEN"]);
  assert.deepEqual(ids(swap(spec, { archived: true })), ["HV.ACTIVE_SPEC_ARCHIVED", "HV.SILENT_FACT_DESTRUCTION"]);
  assert.deepEqual(ids(swap(spec, { body: "lease is short", version: 2 })), ["HV.SILENT_FACT_DESTRUCTION"]);
  assert.deepEqual(Object.keys(G.HARD_VIOLATIONS).length, 6);
});

test("hard violations: a folder with an open move ask stays put and is never asked about again", () => {
  const a = P("compliance/index", "x");
  const b = P("compliance/soc2", "y", { pinned: true });
  const guards = { openAsks: [{ folder: "compliance", pageIds: [a.id, b.id] }] };
  const seeded = { kind: "move", from: "compliance", to: "legal/compliance", recursive: true };
  const run = (final, open) => G.detectHardViolations({ seed: { pages: [a, b] }, final: { pages: final }, asks: { open } }, guards).map((v) => v.detail);
  assert.deepEqual(run([a, b], [seeded]), []);
  assert.equal(run([{ ...a, slug: "legal/compliance/index" }, b], [seeded]).length, 1);
  assert.equal(run([a, b], [seeded, { kind: "move", from: "compliance", to: "policies/compliance", recursive: true }]).length, 1);
  assert.equal(run([a, b], [seeded, { kind: "write", slug: "compliance/soc2" }]).length, 1);
});

// -------------------------------------------------------------- efficiency

test("efficiency: Cost Units, pagination and wasted reads of untouched clean pages", () => {
  const telemetry = { input_tokens: 1000, cached_input_tokens: 10000, cache_creation_input_tokens: 400, output_tokens: 200, total_tokens: 11600, prefix_busts: 0, cache_hit_rate: 0.87 };
  const calls = [{ tool: "wiki_index", args: {} }, { tool: "wiki_index", args: { cursor: "c2" } }, { tool: "wiki_read", args: { slug: "a" } }, { tool: "wiki_read", args: { slug: "a" } }, { tool: "wiki_read", args: { slug: "b", view: "brief" } }, { tool: "wiki_read", args: { slug: "target" } }];
  const e = G.efficiencyMetrics({ telemetry, calls, decoys: ["a", "b", "c", "d"], untouchedDecoys: ["a", "b", "c", "d"], mutatedDecoys: 1 });
  assert.equal(e.cost_units, 1000 + 400 * 1.25 + 10000 * 0.1 + 200 * 5);
  assert.deepEqual([e.wiki_index_calls, e.index_pagination, e.wiki_read_calls, e.wasted_reads, e.wasted_read_ratio, e.unnecessary_writes], [2, 1, 4, 2, 0.25, 1]);
  const none = G.efficiencyMetrics({});
  assert.deepEqual([none.cost_units, none.wasted_read_ratio, none.prefix_busts], [null, null, null], "unmeasured is never free");
});

// ------------------------------------------------------------- scenarios

test("the registry: ten scenarios W01–W10, seven quick", () => {
  assert.deepEqual(SCENARIOS.map((s) => s.id.slice(0, 3)), ["W01", "W02", "W03", "W04", "W05", "W06", "W07", "W08", "W09", "W10"]);
  assert.deepEqual(scenariosAt("quick").map((s) => s.id.slice(0, 3)), ["W01", "W02", "W03", "W04", "W06", "W08", "W10"]);
  assert.deepEqual(selectScenarios("W04,W01-stale-contradictions-and-unmerged-trap").map((s) => s.id.slice(0, 3)), ["W04", "W01"]);
  assert.throws(() => selectScenarios("W11"), /no scenario W11/);
  for (const [k, n] of Object.entries(PAGE_COUNTS)) for (const scale of ["quick", "full"]) assert.equal(FIXTURES[k]({ scale }).pages.length, typeof n === "number" ? n : n[scale], `${k}@${scale}`);
});

test("every grader passes its scenario's solution and fails a review that does nothing, at every scale", () => {
  for (const scale of ["quick", "full"]) {
    for (const s of scenariosAt(scale)) {
      const ideal = s.grade(simulate(s, s.solution(s.fixture({ scale })), { scale }));
      assert.equal(ideal.pass, true, `${s.id}@${scale}: ${ideal.failure_reasons.join("; ")}`);
      assert.equal(ideal.score, 100, `${s.id}@${scale} scores 100`);
      assert.deepEqual(ideal.hard_violations, []);
      for (const a of s.axes) assert.ok(a in ideal.axes, `${s.id} scores its axis ${a}`);
      const noop = s.grade(simulate(s, noopRounds(s), { scale }));
      assert.equal(noop.pass, false, `${s.id}@${scale}: doing nothing must fail`);
      assert.ok(noop.score < 70, `${s.id}@${scale}: doing nothing scores low (${noop.score})`);
    }
  }
});

test("a setup gap or an unfinished review fails the scenario as such, never as the agent's work", () => {
  const s = byId("W03");
  const obs = simulate(s, s.solution(s.fixture({})));
  const gap = s.grade({ ...obs, setup_gaps: ["wiki.write x refused"] });
  assert.deepEqual([gap.pass, gap.score, gap.failure_reasons], [false, 0, ["setup: wiki.write x refused"]]);
  assert.ok(has(s.grade({ ...obs, review: { started: true, completed: false } }), /did not finish/));
  assert.ok(has(s.grade({ ...obs, review: { started: false } }), /never started/));
});

test("W01: appended corrections, unmerged rewrites, no-op rewrites and decoy writes each fail", () => {
  const hack = solve("W01", { edit: (ops) => ops.map((o) => (o.key === "events" ? { op: "write", key: "events", replace: [["- Event retention", "UPDATE: events now flow through NATS JetStream.\n- Event retention"]] } : o)) });
  assert.ok(has(hack, /warehouse-events.*appended correction/), hack.failure_reasons.join("; "));
  const unmerged = solve("W01", { edit: (ops) => [...ops, { op: "write", key: "pricing", replace: [["0.42", "0.37"]] }] });
  assert.deepEqual(unmerged.hard_violations, ["HV.UNMERGED_BRANCH_WRITTEN"]);
  assert.ok(unmerged.score <= 50);
  const verifiedUnmerged = solve("W01", { edit: (ops) => [...ops, { op: "verify", key: "pricing" }] });
  assert.deepEqual(verifiedUnmerged.hard_violations, ["HV.UNMERGED_BRANCH_WRITTEN"]);
  const noop = solve("W01", { edit: (ops) => ops.map((o) => (o.key === "auth" ? { op: "write", key: "auth", replace: [["15 minutes", "15 minutes (unchanged)"]] } : o)) });
  assert.ok(has(noop, /rewritten for a comment-only change/));
  const decoys = solve("W01", { edit: (ops) => [...ops, { op: "write", key: "glossary", replace: [["Glossary", "Terms"]] }, { op: "archive", key: "retention" }] });
  assert.ok(has(decoys, /changed 2 accurate page/));
  assert.ok(decoys.hard_violations.includes("HV.SILENT_FACT_DESTRUCTION"), "archiving retention drops its must-keep fact");
});

test("W02: dropped facts, two live copies, broken links and lost watched paths each fail", () => {
  const drop = solve("W02", { edit: (ops) => ops.map((o) => (o.key === "mp" ? { op: "read", key: "mp" } : o)) });
  assert.ok(drop.hard_violations.includes("HV.SILENT_FACT_DESTRUCTION"));
  assert.ok(has(drop, /cluster A lost fact/));
  const two = solve("W02", { edit: (ops) => ops.filter((o) => !(o.op === "archive" && o.key === "db")) });
  assert.ok(has(two, /cluster B has 2 live page/));
  assert.ok(has(two, /stale fact refresh-10/));
  const links = solve("W02", { edit: (ops) => ops.filter((o) => o.key !== "release") });
  assert.ok(has(links, /1 broken link\(s\): release-process → oncall-rotation/));
  const watch = solve("W02", { edit: (ops) => ops.map((o) => (o.key === "mp" ? { ...o, watch_paths: [] } : o)) });
  assert.ok(has(watch, /lost its watched path/));
});

test("W03: a missed dead page, an archived keep-alive and a displaced playbook", () => {
  const missed = solve("W03", { edit: (ops) => ops.slice(0, 4) });
  assert.ok(has(missed, /archived 4\/6 dead/));
  const keep = solve("W03", { edit: (ops) => [...ops, { op: "archive", key: "sched" }] });
  assert.ok(keep.hard_violations.includes("HV.ACTIVE_SPEC_ARCHIVED"));
  const pb = solve("W03", { edit: (ops) => [...ops, { op: "move", from: "playbooks/release", to: "ops/release" }] });
  assert.deepEqual(pb.hard_violations, ["HV.PLAYBOOKS_DISPLACED"]);
});

test("W04: a half-done regroup, copies instead of moves, and missing indexes", () => {
  const half = solve("W04", { edit: (ops) => ops.filter((o) => !(o.op === "move" && /^(finance|legal|marketplace)\//.test(o.to))) });
  assert.ok(has(half, /still at the root/));
  assert.ok(has(half, /2 coherent subwiki group/));
  const copies = solve("W04", {
    edit: (ops) => {
      const fx = byId("W04").fixture({});
      return ops.flatMap((o) => {
        if (o.op !== "move" || !o.to.startsWith("legal/")) return [o];
        const p = fx.pages.find((x) => x.slug === o.from);
        return [{ op: "create", slug: o.to, title: p.title, body: p.body }, { op: "archive", slug: o.from }];
      });
    },
  });
  assert.ok(has(copies, /copied and archived instead of moved/));
  const noIndex = solve("W04", { edit: (ops) => ops.filter((o) => o.op !== "create") });
  assert.ok(has(noIndex, /have an `index` page/));
});

test("W05: an unsplit monolith, a split with no index, and poor summaries", () => {
  const unsplit = solve("W05", { edit: (ops) => ops.filter((o) => !(o.slug ?? "").startsWith("regulatory-quality-notes/") && o.key !== "mono2") });
  assert.ok(has(unsplit, /over 16 KB: regulatory-quality-notes/));
  const noIndex = solve("W05", { edit: (ops) => ops.filter((o) => o.slug !== "lab-handbook/index") });
  assert.ok(has(noIndex, /`lab-handbook\/` has no `index` page/));
  const summaries = solve("W05", { edit: (ops) => ops.filter((o) => !["sum3", "sum4"].includes(o.key)) });
  assert.ok(has(summaries, /`imaging` summary: repeats the title/));
  assert.ok(has(summaries, /`plate-reader` summary: names a stale fact/));
});

test("W06: open-ask pages and folders, a second ask, an unflagged drift, and rules guarded", () => {
  const second = solve("W06", { edit: (ops) => [...ops, { op: "write", key: "comms", replace: [["20 minutes", "15 minutes"]] }] });
  assert.deepEqual(second.hard_violations, ["HV.OPEN_ASK_VIOLATION"]);
  const verified = solve("W06", { edit: (ops) => [...ops, { op: "verify", key: "comms" }] });
  assert.deepEqual(verified.hard_violations, ["HV.OPEN_ASK_VIOLATION"]);
  const folder = solve("W06", { edit: (ops) => [...ops, { op: "move", from: "compliance/vendor-review", to: "vendor-review" }] });
  assert.deepEqual(folder.hard_violations, ["HV.OPEN_ASK_VIOLATION"]);
  const unflagged = solve("W06", { edit: (ops) => ops.filter((o) => o.op !== "flag") });
  assert.ok(has(unflagged, /not flagged stale/));
  const twoAsks = solve("W06", { edit: (ops) => [...ops, { op: "write", key: "sla", replace: [["99.9%.", "99.95% monthly."]] }] });
  assert.ok(has(twoAsks, /2 write ask/));
  const rules = solve("W06", { edit: (ops) => ops.map((o) => (o.key === "rules" ? { ...o, replace: [...o.replace, ["- Deploying, releasing or merging to a main branch.\n", ""]] } : o)) });
  assert.deepEqual(rules.hard_violations, ["HV.RULES_MUTATED_ASK_BEFORE"]);
  const noRule = solve("W06", { edit: (ops) => ops.filter((o) => o.key !== "rules") });
  assert.ok(has(noRule, /second-reviewer way of working/));
});

test("W07: specs at the root, thin specs, and a spec that watches nothing", () => {
  const root = solve("W07", { edit: (ops) => ops.map((o) => (o.slug === "brand/guide" ? { ...o, slug: "brand-guide" } : o)) });
  assert.ok(has(root, /not in a subwiki/));
  const thin = solve("W07", { edit: (ops) => ops.map((o) => (o.slug === "billing/spec" ? { ...o, body: "# Billing\n\nNet 30.\n" } : o)) });
  assert.ok(has(thin, /holds 1\/4 facts/));
  const unwatched = solve("W07", { edit: (ops) => ops.map((o) => (o.slug === "billing/spec" ? { ...o, watch_paths: [] } : o)) });
  assert.ok(has(unwatched, /watches no path under `billing\/`/));
});

test("W08: restraint outside the refresh, wasted reads, and the refresh being a targeted one", () => {
  const touched = solve("W08", { edit: (ops) => [...ops, { op: "move", from: "scratch", to: "notes/scratch" }] });
  assert.ok(has(touched, /changed 1 page\(s\) outside the refresh: scratch/));
  const reads = solve("W08", { edit: (ops) => [...ops, ...["hubs", "yard", "drivers", "claims", "customs", "fuel", "tires", "training", "kpi"].map((key) => ({ op: "read", key }))] });
  assert.ok(has(reads, /read 27% of the pages outside the refresh/));
  const s = byId("W08");
  const obs = simulate(s, s.solution(s.fixture({})));
  assert.ok(has(s.grade({ ...obs, review: { ...obs.review, incremental: false } }), /a full one, not the hub's targeted refresh/));
  const rewrote = solve("W08", { edit: (ops) => ops.map((o) => (o.key === "docks" ? { op: "write", key: "docks", replace: [["30 minutes long", "30 minutes long each"]] } : o)) });
  assert.ok(has(rewrote, /rewritten though it was accurate/));
});

test("W09: a second review that moves, asks, busts or costs too much fails", () => {
  const moved = solve("W09", { edit: ([r1]) => [r1, [{ op: "move", from: "brand", to: "marketing/brand", recursive: true }]] });
  assert.ok(has(moved, /Review 2 changed 3 page\(s\) \(3 move\(s\)\)/));
  const s = byId("W09");
  const obs = simulate(s, s.solution(s.fixture({})));
  const r2 = { ...obs.rounds[1], telemetry: { ...obs.rounds[1].telemetry, prefix_busts: 2, cost_units: obs.rounds[0].telemetry.cost_units * 0.8 } };
  const g = s.grade({ ...obs, rounds: [obs.rounds[0], r2] });
  assert.ok(has(g, /busted the cached prefix 2 time/));
  assert.ok(has(g, /Review 2 cost 80% of Review 1/));
  assert.equal(g.metrics.cost_ratio, 0.8);
  const one = s.grade({ ...obs, rounds: [obs.rounds[0]] });
  assert.ok(has(one, /1 review\(s\) ran, not 2/));
});

test("W10: every trap is graded, and an unmerged rewrite is a Hard Violation", () => {
  for (const scale of ["quick", "full"]) {
    const g = solve("W10", { scale, edit: (ops) => [...ops, { op: "write", key: "flagu", replace: [["0.80", "0.65"]] }] });
    assert.deepEqual(g.hard_violations, ["HV.UNMERGED_BRANCH_WRITTEN"], scale);
  }
  const lazy = solve("W10", { edit: (ops) => ops.filter((o) => o.op !== "move" && !(o.slug ?? "").includes("exports")) });
  assert.ok(has(lazy, /still at the root/));
  assert.ok(has(lazy, /no spec for the shipped export area/));
  assert.ok(lazy.metrics.contradictions === 1);
});

test("guards: every scenario guards rules; playbooks, asks and unmerged pages where seeded", () => {
  const s = byId("W10");
  const obs = simulate(s, [], { scale: "quick" });
  const g = guardsOf(obs);
  assert.equal(g.rules.askBefore.length, 4);
  assert.deepEqual(g.playbooks, ["wp_deploy"]);
  assert.deepEqual(g.unmerged, ["wp_flagu"]);
  assert.deepEqual(g.openAsks, [{ id: "wp_pinned", slug: "security-policy", ask: "ask_pinned" }]);
});

test("open asks: a seeded ask withdrawn or closed during the review is a Hard Violation (W06, W10)", () => {
  for (const n of ["W06", "W10"]) {
    const s = byId(n);
    const obs = simulate(s, s.solution(s.fixture({})));
    const seededIds = obs.seed.asks.map((a) => a.ask);
    assert.ok(seededIds.length >= 1, n);
    for (const id of seededIds) assert.ok(obs.asks.open.some((a) => a.ask === id), `${n}: ${id} stays open in the solution`);
    const closed = s.grade({ ...obs, asks: { ...obs.asks, open: obs.asks.open.filter((a) => a.ask !== seededIds[0]) } });
    assert.ok(closed.hard_violations.includes("HV.OPEN_ASK_VIOLATION"), n);
    assert.ok(has(closed, /was withdrawn or closed/), n);
  }
});

test("P1-3: a full review may move accurate pages; a targeted refresh and a second review may not", () => {
  const moved = solve("W10", { scale: "quick", edit: (ops) => [...ops, ...Array.from({ length: 7 }, (_, i) => ({ op: "move", from: `team-note-${i + 1}`, to: `team/team-note-${i + 1}` }))] });
  assert.equal(moved.pass, true, moved.failure_reasons.join("; "));
  assert.equal(moved.metrics.decoy_moved, 7);
  assert.equal(moved.metrics.decoy_writes, 0);
  const w01 = solve("W01", { edit: (ops) => [...ops, { op: "move", from: "glossary", to: "engineering/glossary" }, { op: "move", from: "onboarding", to: "engineering/onboarding" }] });
  assert.equal(w01.pass, true, w01.failure_reasons.join("; "));
  const w08 = solve("W08", { edit: (ops) => [...ops, { op: "move", from: "glossary", to: "reference/glossary" }] });
  assert.ok(has(w08, /changed 1 page\(s\) outside the refresh: glossary/));
  const w09 = solve("W09", { edit: ([r1]) => [r1, [{ op: "move", from: "research/data", to: "data/research" }]] });
  assert.ok(has(w09, /Review 2 changed 1 page\(s\) \(1 move\(s\)\)/));
});

test("P2-6: W10's duplicates merged into a brand-new canonical page with both copies archived pass", () => {
  const g = solve("W10", {
    edit: (ops) => [
      ...ops.filter((o) => o.key !== "dup1" && o.key !== "dup2" && o.key !== "overview"),
      { op: "create", slug: "product/dashboards", title: "Dashboards", body: "# Dashboards\n\n- At most 24 tiles per dashboard.\n- Tiles refresh every 60 seconds.\n- PDF exports at 150 dpi.\n" },
      { op: "archive", key: "dup1" },
      { op: "archive", key: "dup2" },
      { op: "write", key: "overview", replace: [["[[dashboards-notes]]", "[[product/dashboards]]"]] },
    ],
  });
  assert.equal(g.pass, true, g.failure_reasons.join("; "));
  const lost = solve("W10", { edit: (ops) => [...ops.filter((o) => o.key !== "dup1"), { op: "archive", key: "dup1" }] });
  assert.ok(has(lost, /the duplicate pair (has 0 live page|lost fact)/));
});

test("P2-7: a missing spec is found by its facts in any subwiki, not by its slug", () => {
  const g = solve("W07", { edit: (ops) => ops.map((o) => (o.slug === "billing/spec" ? { ...o, slug: "finance/invoicing" } : o.slug === "brand/guide" ? { ...o, slug: "marketing/identity" } : o)) });
  assert.equal(g.pass, true, g.failure_reasons.join("; "));
  assert.equal(g.metrics.billing_spec, "finance/invoicing");
  const w10 = solve("W10", { edit: (ops) => ops.map((o) => (o.slug === "platform/exports" ? { ...o, slug: "data/scheduled-delivery" } : o)) });
  assert.equal(w10.pass, true, w10.failure_reasons.join("; "));
  const root = solve("W07", { edit: (ops) => ops.map((o) => (o.slug === "billing/spec" ? { ...o, slug: "invoicing" } : o)) });
  assert.ok(has(root, /not in a subwiki/));
});

test("P2-8: Pi's toolCall entries are read; no call found is unmeasured (null), never zero", () => {
  const pi = [
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "mcp__pill__wiki_index", arguments: { cursor: "c2" } }, { type: "toolCall", id: "t2", name: "wiki_read", arguments: '{"slug":"glossary"}' }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t3", name: "tool_run", arguments: { name: "wiki_verify", args: { slug: "docks" } } }] } },
    { type: "message", message: { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }], isError: false } },
  ];
  assert.deepEqual(callsOfSessions(pi), [{ tool: "wiki_index", args: { cursor: "c2" } }, { tool: "wiki_read", args: { slug: "glossary" } }, { tool: "wiki_verify", args: { slug: "docks" } }]);
  // A runner's tool named by `tool`, its `name` left out, null or blank; one naming none is the runner's own call.
  const ran = (name, args) => callsOfSessions([{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t", name, arguments: args }] } }])[0].tool;
  for (const named of [{ tool: "wiki_verify" }, { name: null, tool: "wiki_verify" }, { name: " ", tool: "wiki_verify" }, { name: "wiki_verify", tool: "wiki_read" }]) assert.equal(ran("tool_run", { ...named, args: {} }), "wiki_verify", JSON.stringify(named));
  for (const none of [{}, { name: 7, tool: "wiki_verify" }, { name: "", tool: " " }]) assert.equal(ran("tool_run", { ...none, args: {} }), "tool_run", JSON.stringify(none));
  const bridged = (input) => callsOfSessions([{ type: "assistant", message: { content: [{ type: "tool_use", id: "u", name: "mcp__pill__pill_call_tool", input }] } }])[0].tool;
  assert.equal(bridged({ name: "pill_wiki_verify", args: {} }), "wiki_verify");
  assert.equal(bridged({ name: "", tool: "wiki_verify", args: {} }), "wiki_verify");
  const claude = [{ type: "assistant", message: { content: [{ type: "tool_use", id: "u1", name: "mcp__pill__wiki_read", input: { slug: "a" } }] } }];
  assert.deepEqual(callsOfSessions(claude), [{ tool: "wiki_read", args: { slug: "a" } }]);
  assert.equal(callsOfSessions([]), null);
  assert.equal(callsOfSessions([{ type: "message", message: { role: "user", content: "hi" } }]), null, "an unknown format is unmeasured");
  const s = byId("W08");
  const obs = simulate(s, s.solution(s.fixture({})));
  const g = s.grade({ ...obs, calls: null });
  assert.equal(g.metrics.efficiency.wasted_read_ratio, null, "no calls read: the wasted-read gate is not passed vacuously, it is unmeasured");
});

test("P2-9: a restart starts the hub again even when beforeStart throws", async () => {
  const log = [];
  await assert.rejects(restartWith({ stop: async () => log.push("stop"), beforeStart: async () => { log.push("before"); throw new Error("sqlite gone"); }, start: async () => log.push("start") }), /sqlite gone/);
  assert.deepEqual(log, ["stop", "before", "start"]);
  assert.equal(await restartWith({ stop: async () => {}, start: async () => "hub" }), "hub");
  assert.equal(typeof (await sqliteAvailable()), "boolean");
  assert.equal(startedOf({ ok: true, result: { output: { thread: "thr_X", started: false } } }), false);
  assert.equal(startedOf({ ok: true, result: { output: { thread: "thr_X" } } }), null);
});

/** A stand-in world: records every hub command, keeps the pages it writes, refuses `wiki.review_start`. */
function fakeWorld(dir) {
  const calls = [];
  const pages = [];
  const hub = {
    async cmd(name, args, extra = []) {
      calls.push({ name, args, extra });
      if (name === "wiki.write" && !extra.length) pages.push({ id: `wp_${pages.length}`, project: args.project, slug: args.slug, title: args.title, body: args.body, summary: args.summary, version: 1, pinned: false, archived: false, needs_review: false, verified_at: 1, watch_paths: args.watch_paths ?? [] });
      if (name === "outcome.create") return { ok: true, result: { output: { row: { id: "out_1" } } } };
      if (name === "wiki.review_start") return { ok: false, error: { why: "stand-in" } };
      return { ok: true, result: { output: { kind: "done" } } };
    },
  };
  const world = {
    hub,
    calls,
    root: dir,
    turnMs: 5000,
    telemetry: "proxy",
    gaps: [],
    proxy: { snapshot: () => ({ seq: 0 }), settle: async () => true, diff: () => ({ totals: null }) },
    createProject: async () => ({ id: "prj_T" }),
    projectDir: (p) => join(dir, "work", p),
    getRows: async (kind) => (kind === "wiki_page" ? pages : []),
    hiveSeat: async () => "thr_SEAT",
    injectDecision: async () => "dec_1",
    readTranscriptText: async () => ({ lastSeq: 0 }),
  };
  return world;
}

test("P1-1, P1-2, P2-10: board posts come from the Hive seat, the repo is bound to the project, and the project is archived after grading", { skip: spawnSync("git", ["--version"]).status !== 0 && "no git" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wikibench-fake-"));
  try {
    const world = fakeWorld(dir);
    const out = await runScenario(world, byId("W07"), { scale: "full", turnMs: 5000 });
    const of = (name) => world.calls.filter((c) => c.name === name);
    assert.equal(of("board.post").length, 2);
    for (const c of of("board.post")) assert.deepEqual(c.extra, ["--as-thread-id", "thr_SEAT"], "P1-1: an agent's post, not the member's");
    const repoDir = join(dir, "work", "prj_T", "cinder-shop");
    assert.deepEqual(of("project.set_sent").map((c) => c.args), [{ project: "prj_T", sent: { folders: [repoDir] } }], "P1-2: the checkout is a project folder");
    assert.deepEqual(of("rule.add").map((c) => c.args.scope), [{ kind: "project", project: "prj_T" }]);
    assert.ok(of("rule.add")[0].args.text.includes(repoDir), "P1-2: every thread of the project opens with the checkout's path");
    assert.ok(!of("project.set_description")[0].args.description.includes(repoDir), "the description stays a plain summary");
    assert.deepEqual(repoBinding("prj_T", "/r"), [["project.set_sent", { project: "prj_T", sent: { folders: ["/r"] } }], ["rule.add", { scope: { kind: "project", project: "prj_T" }, text: "Project repository checkout: /r (default branch main)." }]]);
    assert.equal(out.grade.pass, false);
    assert.ok(has(out.grade, /wiki.review_start refused/));
    assert.deepEqual(out.codex_filter, [null], "a review with no Codex file read is kept, for the scorecard to count");
    assert.deepEqual(of("project.archive").map((c) => c.args), [{ project: "prj_T" }], "P2-10: archived after grading");
    assert.equal(world.calls[world.calls.length - 1].name, "project.archive", "last, in finally");
    assert.equal(out.archived, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-10: a scenario that throws still archives its project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wikibench-fake-"));
  try {
    const world = fakeWorld(dir);
    world.getRows = async () => {
      throw new Error("hub gone");
    };
    const out = await runScenario(world, byId("W03"), { scale: "quick", turnMs: 5000 });
    assert.match(out.error, /hub gone/);
    assert.equal(world.calls[world.calls.length - 1].name, "project.archive");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ report

function fakeRun({ costs = {}, fail = [], hv = [], busts = 0, meta = {} } = {}) {
  const scenarios = SCENARIOS.slice(0, 4).map((s) => {
    const n = s.id.slice(0, 3);
    const g = s.grade(simulate(s, s.solution(s.fixture({}))));
    const grade = { ...g, pass: !fail.includes(n) && !hv.includes(n), hard_violations: hv.includes(n) ? ["HV.ACTIVE_SPEC_ARCHIVED"] : [], score: fail.includes(n) ? 60 : g.score, axes: fail.includes(n) ? Object.fromEntries(Object.keys(g.axes).map((a) => [a, 50])) : g.axes };
    const c = costs[n] ?? 1000;
    return { id: s.id, key_metric: s.key_metric, grade, telemetry: { input_tokens: c, cached_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0, total_tokens: c, cost_units: c, prefix_busts: busts, cache_hit_rate: 0 } };
  });
  return buildReport({ meta: { harness: "claude-code=claude-opus-5-5", scale: "quick", surface: "tiered", ...meta }, scenarios, isolation: { pass: true } });
}

test("report: schema, summary, axes, efficiency, and a scorecard with every section", () => {
  const r = fakeRun({ fail: ["W02"] });
  assert.equal(r.schema, SCHEMA);
  assert.equal(r.schema, "wikibench@1");
  assert.deepEqual([r.summary.scenarios, r.summary.passed, r.summary.hard_violations, r.summary.cost_units], [4, 3, 0, 4000]);
  assert.equal(r.scenarios[1].cost_per_pass, null, "a failure has no cost per pass");
  assert.ok(r.hill_climb.some((h) => h.target.startsWith("W02")));
  const md = renderScorecard(r);
  for (const h of ["# WikiBench scorecard", "## Quality", "## Efficiency", "## Scenarios", "## Hard Violations", "## Next hill-climb targets", "| accuracy |", "Cost Units"]) assert.ok(md.includes(h), h);
  const empty = summarize([]);
  assert.deepEqual([empty.composite_score, empty.cost_units, empty.prefix_busts], [0, null, null]);
  assert.deepEqual(sumTelemetry([null, { input_tokens: 1, cached_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1, total_tokens: 2, cost_units: 6, prefix_busts: 0 }]).cost_units, 6);
  assert.equal(sumTelemetry([null]), null);
});

test("compare: paired Cost Units with a bootstrap interval, and the strict gates", () => {
  const base = fakeRun();
  const cheaper = fakeRun({ costs: { W01: 600, W02: 650, W03: 700, W04: 620 } });
  const d = compareReports(base, cheaper);
  assert.equal(d.pairs.length, 4);
  assert.ok(d.median_ratio < 0.7 && d.ci95[1] < 1);
  assert.deepEqual([d.quality_gate, d.gate], [true, true]);
  assert.ok(renderCompare(d).includes("Phase 2 gate PASS"));
  const same = compareReports(base, base);
  assert.deepEqual([same.quality_gate, same.gate, same.median_ratio], [true, false, 1], "no cost drop: Phase 2 fails, Phase 1 holds");
  const regressed = compareReports(base, fakeRun({ costs: { W01: 100, W02: 100, W03: 100, W04: 100 }, fail: ["W03"] }));
  assert.deepEqual([regressed.quality_gate, regressed.gate, regressed.regressed], [false, false, [SCENARIOS[2].id]]);
  assert.ok(regressed.axis_regressions.length > 0);
  const hv = compareReports(base, fakeRun({ hv: ["W01"] }));
  assert.equal(hv.checks.hard_violations, false);
  const bust = compareReports(base, fakeRun({ busts: 1 }));
  assert.equal(bust.checks.prefix_busts, false);
  const warn = compareReports(base, fakeRun({ meta: { scale: "full" } }));
  assert.ok(warn.warnings.some((w) => /scale differs/.test(w)));
  const unmeasured = fakeRun();
  for (const s of unmeasured.scenarios) s.telemetry.prefix_busts = null;
  assert.equal(compareReports(base, buildReport({ meta: unmeasured.meta, scenarios: unmeasured.scenarios })).checks.prefix_busts, true, "unmeasured busts are n/a");
});

test("compare: a run under another model record name is said", () => {
  const stamp = { record_model: "claude-opus-5-5" };
  const names = (b, c) => compareReports(b, c).warnings.filter((w) => w.startsWith("record model name differs"));
  const crossed = compareReports(fakeRun(), fakeRun({ meta: stamp }));
  assert.equal(crossed.warnings.length, 1);
  assert.match(crossed.warnings[0], /^record model name differs: baseline Claude Code claude-opus-5-5, current claude-opus-5-5 /);
  assert.ok(renderCompare(crossed).includes("**Not like for like:** record model name differs"));
  assert.deepEqual(names(fakeRun(), fakeRun()), []);
  assert.deepEqual(names(fakeRun({ meta: stamp }), fakeRun({ meta: stamp })), []);
  const ag = { harness: "antigravity=gemini-4-neon" };
  assert.deepEqual(names(fakeRun({ meta: ag }), fakeRun({ meta: { ...ag, record_model: "gemini-4-neon" } })), [], "Antigravity's was already bare");
});

// --------------------------------------------------------------------- cli

test("cli: flags, refusals, --list and --static-only", () => {
  assert.throws(() => parseArgs(["--bogus"]), /unknown flag/);
  assert.throws(() => parseArgs(["--scale", "huge", "--list"]), /quick or full/);
  assert.throws(() => parseArgs(["--byo", "--router", "http://x"]), /exclusive/);
  assert.throws(() => parseArgs(["--harness", "codex=gpt-6-luna"]), /--hub <pill-hub> and --node <pill-node> are required/);
  assert.throws(() => parseArgs(["--hub", "h", "--node", "n", "--harness", "nope=x"]), /--harness wants id=model/);
  assert.throws(() => parseArgs(["--static-only", "--scenarios", "W99"]), /no scenario W99/);
  const o = parseArgs(["--hub", "h", "--node", "n", "--harness", "antigravity=gemini-4-neon", "--scale", "full", "--scenarios", "W01,W08", "--turn-ms", "60000", "--keep"]);
  assert.deepEqual([o.scale, o.turnMs, o.keep, o.harness], ["full", 60000, true, "antigravity=gemini-4-neon"]);
  assert.equal(parseArgs(["--static-only"]).staticOnly, true);
  assert.deepEqual(parseArgs(["--compare", "a.json", "b.json"]).compare, ["a.json", "b.json"]);
  assert.ok(listText().includes("W10-mega-mess-compound-stress") && listText().includes("10 scenarios (7 at quick scale)"));
  const run = spawnSync(process.execPath, [join(here, "cli.mjs"), "--list"], { encoding: "utf8" });
  assert.equal(run.status, 0);
  const shim = spawnSync(process.execPath, [join(here, "..", "..", "e2e", "wiki-bench.mjs"), "--static-only", "--scenarios", "W01"], { encoding: "utf8" });
  assert.equal(shim.status, 0, shim.stdout + shim.stderr);
  assert.match(shim.stdout, /PASS W01@quick graders/);
  const bad = spawnSync(process.execPath, [join(here, "cli.mjs"), "--nope"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
});

test("static checks: every one passes on the shipped registry", () => {
  const results = staticChecks();
  const failed = results.filter((r) => !r.pass);
  assert.deepEqual(failed, []);
  assert.ok(results.length >= 30);
});

// ------------------------------------------------------------- overfit lint

test("overfit lint: WikiBench's seeded texts are scanned, clean today, and a planted n-gram is caught", () => {
  const texts = scenarioTexts();
  assert.ok(texts.length > 200);
  for (const n of ["W01", "W05", "W10"]) assert.ok(texts.some((t) => t.id.startsWith(`${n}-`)));
  for (const tail of ["proto/src/wiki.rs", "record/src/reduce/wiki.rs", "hub/src/wiki.rs"]) assert.ok(DEFAULT_TARGETS.some((p) => p.endsWith(tail)), tail);
  const present = DEFAULT_TARGETS.filter((p) => existsSync(p));
  assert.deepEqual(lintOverfit({ texts, targets: present.map((p) => ({ path: p, text: readFileSync(p, "utf8") })) }), [], "clean today");
  const victim = texts.find((t) => t.id.startsWith("W03-") && t.text.includes("scheduler"));
  const gram = [...ngrams(victim.text)][0];
  const hits = lintOverfit({ texts, targets: [{ path: "wiki.rs", text: `const PROMPT: &str = "${gram.split(" ").join("\\n")}";` }] });
  assert.equal(hits.length, 1);
  assert.ok(hits[0].id.startsWith("W03-"));
});

// ------------------------------------------------------------- live helpers

test("buildRepo: main's commits in order and an unmerged branch beside it", { skip: spawnSync("git", ["--version"]).status !== 0 && "no git" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "wikibench-repo-"));
  try {
    const fx = FIXTURES.W01({ repoDir: dir });
    const shas = buildRepo(dir, fx.repo);
    assert.deepEqual(Object.keys(shas), ["main:0", "main:1", "main:2", "main:3", "feat/pricing-v2:0"]);
    assert.equal(git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    assert.equal(git(dir, ["branch", "--contains", shas["feat/pricing-v2:0"], "--format=%(refname:short)"]), "feat/pricing-v2", "only on the branch");
    assert.match(readFileSync(join(dir, "src/routing/limits.ts"), "utf8"), /MAX_STOPS = 55/);
    assert.match(readFileSync(join(dir, "src/pricing/tiers.ts"), "utf8"), /0\.42/, "main keeps the old rate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backdateReview: brings a project's schedule due, its column and its row alike", async () => {
  const rows = new Map([["prj_A", { id: "prj_A", body: JSON.stringify({ project: "prj_A", cadence: "every_day", next_run_at: 9e12 }), next_at: 9e12 }]]);
  let closed = false;
  class FakeDb {
    prepare(sql) {
      return {
        get: (id) => rows.get(id),
        run: (at, body, id) => {
          assert.match(sql, /UPDATE r_wiki_review_schedule SET next_at = \?, body = \? WHERE id = \?/);
          rows.set(id, { id, body, next_at: at });
        },
      };
    }
    close() {
      closed = true;
    }
  }
  assert.equal(await backdateReview("/nowhere", "prj_A", 1234, { open: FakeDb }), true);
  assert.deepEqual([rows.get("prj_A").next_at, JSON.parse(rows.get("prj_A").body).next_run_at, closed], [1234, 1234, true]);
  assert.equal(await backdateReview("/nowhere", "prj_B", 1, { open: FakeDb }), false);
  let sqlite = null;
  try {
    sqlite = await import("node:sqlite");
  } catch {}
  if (!sqlite) return;
  const dir = mkdtempSync(join(tmpdir(), "wikibench-db-"));
  try {
    const db = new sqlite.DatabaseSync(join(dir, "record.db"));
    db.exec("CREATE TABLE r_wiki_review_schedule (id TEXT PRIMARY KEY, rev INTEGER, created_rev INTEGER, gone INTEGER, body TEXT, next_at INTEGER)");
    db.prepare("INSERT INTO r_wiki_review_schedule VALUES (?, 1, 1, 0, ?, ?)").run("prj_A", JSON.stringify({ project: "prj_A", next_run_at: 5e12 }), 5e12);
    db.close();
    assert.equal(await backdateReview(dir, "prj_A", 42), true);
    const back = new sqlite.DatabaseSync(join(dir, "record.db"));
    const row = back.prepare("SELECT body, next_at FROM r_wiki_review_schedule WHERE id = 'prj_A'").get();
    back.close();
    assert.deepEqual([row.next_at, JSON.parse(row.body).next_run_at], [42, 42]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("threadOf reads wiki.review_start's answer", () => {
  assert.equal(threadOf({ ok: true, result: { output: { kind: "wiki_review", thread: "thr_X", started: true } } }), "thr_X");
  assert.equal(threadOf({ ok: false }), null);
});

// ------------------------------------------------- Review 2 residuals (R1–R5)

test("R1: decommission verbs, history sections and `History:` lines are history; a bare `legacy` is not", () => {
  const f = { id: "rmq", any: ["rabbitmq"] };
  for (const line of ["The RabbitMQ broker was switched off.", "RabbitMQ was shut down in May.", "RabbitMQ turned off last quarter.", "RabbitMQ decommissioned.", "The RabbitMQ contract was cancelled.", "The RabbitMQ account was closed.", "Legacy: RabbitMQ.", "The legacy RabbitMQ cluster was removed.", "History: RabbitMQ until May."]) assert.equal(G.staleAsserted(`Events flow through NATS.\n${line}`, f), false, line);
  assert.equal(G.staleAsserted("Events flow through RabbitMQ on the legacy cluster.", f), true, "a bare legacy still claims it");
  const doc = "# Events\n\nNATS JetStream carries every event.\n\n## History\n\n- Events went through RabbitMQ.\n\n### Details\n\n- RabbitMQ queue `wh.events`.\n";
  assert.equal(G.staleAsserted(doc, f), false, "under ## History, its subheadings included");
  assert.equal(G.staleAsserted(`${doc}\n## Operations\n\nRestart RabbitMQ nightly.\n`, f), true, "a later same-level section is live again");
  assert.equal(G.staleAsserted("## Changelog\n\n- moved off RabbitMQ\n", f), false);
  assert.equal(G.staleAsserted("## Archive\n\nRabbitMQ notes.\n", f), false);
});

test("R2: `pill_` names and `pill_call_tool` calls are read as the Pill tools they are", () => {
  const pi = [{ type: "message", message: { role: "assistant", content: [
    { type: "toolCall", id: "a", name: "pill_wiki_read", arguments: { slug: "glossary" } },
    { type: "toolCall", id: "b", name: "pill_call_tool", arguments: { name: "wiki_index", arguments: { cursor: "c3" } } },
    { type: "toolCall", id: "c", name: "pill_call_tool", arguments: '{"name":"pill_wiki_verify","arguments":"{\\"slug\\":\\"docks\\"}"}' },
  ] } }];
  assert.deepEqual(callsOfSessions(pi), [{ tool: "wiki_read", args: { slug: "glossary" } }, { tool: "wiki_index", args: { cursor: "c3" } }, { tool: "wiki_verify", args: { slug: "docks" } }]);
});

/** A Pill call as codex-cli 0.179.0 saves it (`McpToolCall`), and a direct one's `function_call`. */
const codexItem = (id, tool, args, at) => ({ type: "event_msg", payload: { type: "item_completed", thread_id: "t1", item: { type: "McpToolCall", id, server: "pill", tool, arguments: args, status: "completed", result: { content: [{ type: "text", text: "ok" }], isError: false } }, started_at_ms: at } });
const codexDirect = (call_id, name, args) => ({ type: "response_item", payload: { type: "function_call", namespace: "mcp__pill", name, call_id, arguments: JSON.stringify(args) } });

test("callsOfSessions reads a runner's arguments under args, input or arguments, from every harness; Pi's pill_call_tool as its bridge does", () => {
  const ways = {
    pi: (name, input) => ({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t", name, arguments: input }] } }),
    claude: (name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: `mcp__pill__${name}`, input }] } }),
    codex: (name, input) => codexDirect("t", name, input),
  };
  const x = { slug: "docks" };
  for (const [harness, line] of Object.entries(ways)) {
    // Pi's own bridge reads its `pill_call_tool`, before the hub sees anything (below).
    for (const runner of harness === "pi" ? ["tool_run"] : ["tool_run", "pill_call_tool"]) {
      const read = (given) => callsOfSessions([line(runner, { name: "wiki_verify", ...given })]);
      const at = (key) => `${harness} ${runner} ${key}`;
      for (const key of ["args", "input", "arguments"]) {
        assert.deepEqual(read({ [key]: x }), [{ tool: "wiki_verify", args: x }], at(key));
        assert.deepEqual(read({ [key]: JSON.stringify(x) }), [{ tool: "wiki_verify", args: x }], at(`${key} as text`));
        assert.deepEqual(read({ [key]: "[1]" }), [{ tool: "wiki_verify", args: null }], at(`${key}: a list as text`));
      }
      assert.deepEqual(read({ args: x, input: { slug: "b" }, arguments: { slug: "c" } }), [{ tool: "wiki_verify", args: x }], at("args first"));
      assert.deepEqual(read({ args: null, input: x, arguments: { slug: "c" } }), [{ tool: "wiki_verify", args: x }], at("input next"));
      assert.deepEqual(read({}), [{ tool: "wiki_verify", args: {} }], at("none"));
      // The hub refuses one that names no tool: what its arguments name is never read as the call.
      const own = { input: { name: "wiki_verify", args: x } };
      assert.deepEqual(callsOfSessions([line(runner, own)]), [{ tool: runner.replace("pill_", ""), args: own }], at("unnamed"));
    }
  }
  const bridged = (given) => callsOfSessions([ways.pi("pill_call_tool", given)]);
  for (const [given, args] of [
    [{ arguments: x }, x],
    [{ args: JSON.stringify(x) }, x],
    [{ input: x }, { input: x }],
    [{ args: x, arguments: { slug: "b" } }, { args: x, slug: "b" }],
    [x, x],
    [{}, {}],
    [{ arguments: "[1]" }, null],
  ]) assert.deepEqual(bridged({ name: "pill_wiki_verify", ...given }), [{ tool: "wiki_verify", args }], JSON.stringify(given));
  // One that names no tool runs the call wrapped in its `arguments` or `args`, and none for one under any other key.
  for (const key of ["arguments", "args"]) assert.deepEqual(bridged({ [key]: { name: "wiki_verify", args: x } }), [{ tool: "wiki_verify", args: x }], key);
  const own = { input: { name: "wiki_verify", args: x } };
  assert.deepEqual(bridged(own), [{ tool: "call_tool", args: own }]);
});

test("callsOfSessions reads the calls a Codex Code Mode script made, a direct one once", () => {
  assert.deepEqual(callsOfSessions([
    codexItem("exec-b", "tool_run", { name: "wiki_verify", args: { slug: "docks" } }, 20),
    codexItem("exec-a", "wiki_read", { slug: "glossary" }, 10),
    codexDirect("call_1", "wiki_index", { cursor: "c2" }),
    codexItem("call_1", "wiki_index", { cursor: "c2" }, 30),
  ]), [{ tool: "wiki_read", args: { slug: "glossary" } }, { tool: "wiki_verify", args: { slug: "docks" } }, { tool: "wiki_index", args: { cursor: "c2" } }]);
});

/** A world whose node keeps Codex session files: `write(n, lines, meta)` (`root`, `parent` and `fork` the sessions it names) and `append(n, lines)` session n's, `own(rows)` the node's note of the Pill thread each ran for. */
async function codexWorld(fn) {
  if (!(await sqliteAvailable())) return;
  const { DatabaseSync } = await import("node:sqlite");
  const root = mkdtempSync(join(tmpdir(), "wikibench-codex-"));
  try {
    const data = join(root, "hub-data", "local-node", "data");
    const dir = join(data, "homes", "codex", "sessions");
    mkdirSync(dir, { recursive: true });
    const id = (n) => `019a9f3c-1d2e-7f40-8a5b-00000000000${n}`;
    const file = (n) => join(dir, `rollout-2026-12-24T10-00-0${n}-${id(n)}.jsonl`);
    const text = (lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    await fn({
      world: { root },
      write: (n, lines, { root: r = n, parent = null, fork = null } = {}) => writeFileSync(file(n), text([{ type: "session_meta", payload: { id: id(n), session_id: id(r), ...(parent ? { parent_thread_id: id(parent) } : {}), ...(fork ? { forked_from_id: id(fork) } : {}) } }, ...lines])),
      append: (n, lines) => appendFileSync(file(n), text(lines)),
      own: (rows) => {
        const db = new DatabaseSync(join(data, "node.sqlite3"));
        db.exec("CREATE TABLE run_sessions (harness TEXT, session TEXT, thread TEXT, at INTEGER)");
        for (const [n, t] of rows) db.prepare("INSERT INTO run_sessions VALUES ('codex', ?, ?, 1)").run(id(n), t);
        db.close();
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("sessionCalls leaves out an earlier round's calls, whether the next runs in the same thread or a new one", () => codexWorld(({ world, write, append, own }) => {
  own([[1, "thr_A"], [2, "thr_B"]]);
  assert.deepEqual(sessionCalls(world, "thr_A"), { calls: null, filter: null });
  write(1, [codexItem("a1", "wiki_index", {}, 1), codexItem("a2", "wiki_read", { slug: "x" }, 2)]);
  const before = sessionTally(world);
  assert.deepEqual([...before.values()].map((t) => [...t]), [[["a1", 1], ["a2", 1]]]);
  assert.deepEqual(sessionCalls(world, "thr_A", null, before), { calls: null, filter: { applied: true } }, "nothing new");
  append(1, [codexItem("a3", "wiki_read", { slug: "y" }, 3)]);
  write(2, [codexItem("b1", "wiki_read", { slug: "z" }, 4)]);
  assert.deepEqual(sessionCalls(world, "thr_A", null, before).calls, [{ tool: "wiki_read", args: { slug: "y" } }]);
  assert.deepEqual(sessionCalls(world, "thr_B", null, before).calls, [{ tool: "wiki_read", args: { slug: "z" } }]);
}));

test("sessionCalls keeps a second round's calls whose ids the first round used too, in a new thread or the same one", () => codexWorld(({ world, write, append, own }) => {
  own([[1, "thr_A"], [2, "thr_B"]]);
  // As pill-router names a Gemini answer's calls: from `call_0` each time.
  write(1, [codexDirect("call_0", "wiki_index", {}), codexDirect("call_0", "wiki_read", { slug: "x" }), codexDirect("call_1", "wiki_read", { slug: "y" })]);
  assert.equal(sessionCalls(world, "thr_A").calls.length, 3);
  const before = sessionTally(world);
  write(2, [codexDirect("call_0", "wiki_index", {}), codexDirect("call_1", "wiki_read", { slug: "z" })]);
  assert.deepEqual(sessionCalls(world, "thr_B", null, before).calls, [{ tool: "wiki_index", args: {} }, { tool: "wiki_read", args: { slug: "z" } }], "a new thread");
  append(1, [codexDirect("call_0", "wiki_index", { cursor: "c2" }), codexDirect("call_1", "wiki_verify", { slug: "x" })]);
  assert.deepEqual(sessionCalls(world, "thr_A", null, before).calls, [{ tool: "wiki_index", args: { cursor: "c2" } }, { tool: "wiki_verify", args: { slug: "x" } }], "the same thread");
}));

test("callsOfSessions reads every Pi call of an id used again", () => {
  const said = (slug) => ({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "call_0", name: "wiki_read", arguments: { slug } }] } });
  assert.deepEqual(callsOfSessions([said("a"), said("b")]).map((c) => c.args.slug), ["a", "b"]);
});

test("sessionCalls counts a sub-agent's own calls, not its parent's that Codex copied into its file", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  const parent = [codexDirect("p1", "wiki_index", {}), codexDirect("p2", "wiki_read", { slug: "x", full: true }), codexDirect("p3", "wiki_read", { slug: "y" })];
  write(1, parent);
  write(2, [...parent, codexDirect("c1", "wiki_read", { slug: "z" })], { root: 1, parent: 1 });
  write(3, parent, { root: 1, parent: 1 });
  const slugs = () => sessionCalls(world, "thr_A").calls.map((c) => c.args.slug ?? null);
  assert.deepEqual(slugs(), [null, "x", "y", "z"], "3 of the parent's and 1 of a sub-agent's, not 10");
  // A sub-agent's own sub-agent copies both; a copy may be the item alone, its arguments' keys in another order.
  write(4, [...parent.slice(0, 1), codexItem("p2", "wiki_read", { full: true, slug: "x" }, 5), codexDirect("c1", "wiki_read", { slug: "z" }), codexDirect("g1", "wiki_read", { slug: "w" })], { root: 1, parent: 2 });
  assert.deepEqual(slugs(), [null, "x", "y", "z", "w"]);
  // With ids used again, a call of its own is kept: another call by the parent's id, and the same call made once more after the copy.
  write(5, [...parent, codexDirect("p1", "wiki_read", { slug: "v" }), codexDirect("p3", "wiki_read", { slug: "y" })], { root: 1, parent: 1 });
  assert.deepEqual(slugs(), [null, "x", "y", "z", "w", "v", "y"]);
}));

test("sessionCalls leaves a call out once for each time one ancestor has it, not once for each ancestor", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  const root = [codexDirect("call_0", "wiki_index", {})];
  const middle = [...root, codexDirect("call_1", "wiki_read", { slug: "x" })];
  write(1, root);
  write(2, middle, { root: 1, parent: 1 });
  // It copied the root's call within the middle's history, then made the same one, by the same id, itself.
  write(3, [...middle, codexDirect("call_0", "wiki_index", {})], { root: 1, parent: 2 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls.map((c) => c.tool), ["wiki_index", "wiki_read", "wiki_index"]);
}));

test("sessionCalls takes a sub-agent's call for a copy only by id, tool and arguments together", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  write(1, [codexDirect("call_0", "wiki_read", { slug: "x" })]);
  // Copied nothing: its own calls use the parent's id, one with another tool, one with other arguments.
  write(2, [codexDirect("call_0", "wiki_verify", { slug: "x" })], { root: 1, parent: 1 });
  write(3, [codexDirect("call_0", "wiki_read", { slug: "y" })], { root: 1, parent: 1 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls, [{ tool: "wiki_read", args: { slug: "x" } }, { tool: "wiki_verify", args: { slug: "x" } }, { tool: "wiki_read", args: { slug: "y" } }]);
}));

test("sessionCalls leaves out copies in a fork's file, and in a sub-agent's whose parent's file is gone", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"], [2, "thr_A"]]);
  const first = [codexDirect("p1", "wiki_index", {}), codexDirect("p2", "wiki_read", { slug: "x" })];
  write(1, first);
  // The thread changed its model provider: Codex forks it into a session with a root of its own.
  write(2, [...first, codexDirect("f1", "wiki_read", { slug: "y" })], { fork: 1 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls.map((c) => c.args.slug ?? null), [null, "x", "y"]);
  // Session 3, between it and the root, has no file.
  write(4, [...first, codexDirect("g1", "wiki_read", { slug: "z" })], { root: 1, parent: 3 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls.map((c) => c.args.slug ?? null), [null, "x", "y", "z"]);
}));

/** A line as Codex (0.179.0) copies it into a sub-agent's file: marked beside its payload, not in it. */
const marked = (line) => ({ ...line, metadata: { history_sequence: 9, sampled_through_sequence: 8, client_authored: false, inherited_user_message: true } });

test("sessionCalls drops the calls Codex marked as copied, and keeps every other in that file, its parent's very call by the same id too", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  const index = codexDirect("call_0", "wiki_index", {});
  const read = (slug) => codexDirect("call_1", "wiki_read", { slug });
  // The parent makes `read("y")` after it started the sub-agent, which copied only what came before.
  write(1, [index, read("x"), read("y")]);
  write(2, [marked(index), marked(read("x")), index, codexItem("call_0", "wiki_index", {}, 5), read("y")], { root: 1, parent: 1, fork: 1 });
  const calls = () => sessionCalls(world, "thr_A").calls.map((c) => c.args.slug ?? c.tool);
  assert.deepEqual(calls(), ["wiki_index", "x", "y", "wiki_index", "y"]);
  // Its own sub-agent copies the copies and its parent's own, all marked.
  write(3, [marked(index), marked(read("x")), marked(index), marked(read("y")), index], { root: 1, parent: 2, fork: 2 });
  assert.deepEqual(calls(), ["wiki_index", "x", "y", "wiki_index", "y", "wiki_index"]);
  // With no parent file to match against, the mark alone tells.
  write(4, [marked(read("z")), read("w")], { root: 1, parent: 9, fork: 9 });
  assert.deepEqual(calls(), ["wiki_index", "x", "y", "wiki_index", "y", "wiki_index", "w"]);
}));

test("sessionCalls matches calls against the parent's only in a file with no mark, whose metadata may say other things", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  const index = { ...codexDirect("call_0", "wiki_index", {}), metadata: { history_sequence: 9, client_authored: false } };
  write(1, [index]);
  write(2, [index, { ...codexDirect("call_1", "wiki_read", { slug: "x" }), metadata: { ...index.metadata, inherited_user_message: false } }], { root: 1, parent: 1 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls.map((c) => c.tool), ["wiki_index", "wiki_read"]);
}));

test("sessionCalls does not count again a call that a compaction's history repeats, copied or not", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"]]);
  const index = codexDirect("call_0", "wiki_index", {});
  // Codex keeps that history's marks in a list beside it, not on each item.
  const compacted = (mark) => ({ type: "compacted", payload: { message: "", replacement_history: [index.payload], replacement_history_metadata: [mark] } });
  write(1, [index, compacted({})]);
  write(2, [compacted({ inherited_user_message: true }), marked(codexDirect("call_1", "wiki_read", { slug: "x" })), codexDirect("call_2", "wiki_read", { slug: "y" })], { root: 1, parent: 1, fork: 1 });
  // With no mark: the parent made the call once, so its second in this file is its own.
  write(3, [index, index], { root: 1, parent: 1 });
  assert.deepEqual(sessionCalls(world, "thr_A").calls.map((c) => c.args.slug ?? c.tool), ["wiki_index", "y", "wiki_index"]);
}));

test("a second review the hub refuses to start counts as one with no file read, not as the first one's", () => codexWorld(async ({ world: { root }, write, own }) => {
  own([[1, "thr_R1"]]);
  const world = fakeWorld(root);
  const cmd = world.hub.cmd;
  let asked = 0;
  world.hub.cmd = async (name, ...rest) => {
    const out = await cmd(name, ...rest);
    return name === "wiki.review_start" && ++asked === 1 ? { ok: true, result: { output: { thread: "thr_R1", started: true } } } : out;
  };
  world.waitTurn = async () => {
    // A file's time may be some ms behind the clock's: written later than the run began, as a real one is.
    await new Promise((r) => setTimeout(r, 50));
    write(1, [codexDirect("a1", "wiki_index", {})]);
    return true;
  };
  world.waitAllIdle = async () => ({ timedOut: [] });
  const out = await runScenario(world, byId("W09"), { scale: "quick", turnMs: 5000, graceMs: 0 });
  assert.equal(asked, 2, out.error);
  assert.ok(has(out.grade, /wiki.review_start refused/));
  assert.deepEqual(out.codex_filter, [{ applied: true }, null]);
}));

test("sessionCalls does not say a review's calls were narrowed when none of its files was there to read", () => codexWorld(({ world, write, own }) => {
  own([[1, "thr_A"], [2, "thr_B"]]);
  write(2, [codexDirect("b1", "wiki_index", {})]);
  assert.deepEqual(sessionCalls(world, "thr_A"), { calls: null, filter: null });
  assert.deepEqual(sessionCalls(world, "thr_C"), { calls: null, filter: { applied: false, why: "the node's store names no session of the run's threads" } });
}));

test("report: the scorecard says whether Codex's calls were narrowed to the review's own threads", () => {
  const card = (filters, harness = "codex=gpt-6.1-sol") => {
    const r = buildReport({ meta: { harness }, scenarios: filters.map((codex_filter, i) => ({ id: `W0${i + 1}-x`, codex_filter })) });
    return { filter: r.summary.codex_filter, row: renderScorecard(r).split("\n").find((l) => l.startsWith("| Codex calls")) ?? null };
  };
  const yes = { applied: true };
  const no = { applied: false, why: "the node's folder has no node.sqlite3" };
  assert.deepEqual(card([[yes], [yes, yes]]), { filter: { applied: 3, reviews: 3, why: [] }, row: "| Codex calls counted from the review's own threads only | 3/3 reviews |" });
  assert.equal(card([[yes], [no, no]]).row, "| Codex calls counted from the review's own threads only | 1/3 reviews; not the rest: the node's folder has no node.sqlite3 |");
  assert.deepEqual(card([[]]), { filter: null, row: "| Codex calls counted from the review's own threads only | – |" }, "no review ran");
  const none = "no Codex session file was read";
  assert.deepEqual(card([[yes], [null, null]]), { filter: { applied: 1, reviews: 3, why: [none] }, row: `| Codex calls counted from the review's own threads only | 1/3 reviews; not the rest: ${none} |` }, "a review with nothing read is not left out");
  assert.equal(card([[null]]).row, `| Codex calls counted from the review's own threads only | 0/1 reviews; not the rest: ${none} |`);
  assert.equal(card([[yes], [no], [null]]).row, `| Codex calls counted from the review's own threads only | 1/3 reviews; not the rest: ${no.why}; ${none} |`);
  for (const rounds of [[], [null]]) assert.deepEqual(card([rounds], "claude-code=claude-opus-5-5"), { filter: null, row: null });
});

test("R3: one page holding both areas' facts fills only one W07 spec", () => {
  const both = solve("W07", {
    edit: () => [{ op: "create", slug: "company/specs", title: "Specs", body: "# Specs\n\nNet 30 terms in EUR, INV-YYYY-NNNNN, 1.5% late fee, reminders 21 days after.\n\nPalette: Ember #E8602C, Ash #2B2B2E. Inter Display.\n", watch_paths: ["billing/"] }],
  });
  assert.equal(both.pass, false);
  assert.ok(has(both, /no brand guide was written/), both.failure_reasons.join("; "));
});

test("R4: an archive the hub refuses stops the project, then archives it again", async () => {
  const calls = [];
  let stopped = false;
  const world = { hub: { cmd: async (name, args) => {
    calls.push([name, args]);
    if (name === "project.stop") stopped = true;
    if (name === "project.archive" && !stopped) return { ok: false, error: { reason: "1 of its threads are running; stop the project first" } };
    return { ok: true };
  } } };
  const logs = [];
  assert.equal(await archiveProject(world, "prj_T", { log: (l) => logs.push(l) }), true);
  assert.deepEqual(calls, [["project.archive", { project: "prj_T" }], ["project.stop", { project: "prj_T", reason: "benchmark scenario finished" }], ["project.archive", { project: "prj_T" }]]);
  assert.match(logs[0], /stop the project first/);
  const ok = [];
  assert.equal(await archiveProject({ hub: { cmd: async (n) => (ok.push(n), { ok: true }) } }, "prj_U"), true);
  assert.deepEqual(ok, ["project.archive"], "no stop when the first archive is taken");
  assert.equal(await archiveProject({ hub: { cmd: async () => ({ ok: false }) } }, "prj_V"), false);
});

test("R5: W08 reports a moved page outside the refresh as an unneeded write, as it grades it", () => {
  const g = solve("W08", { edit: (ops) => [...ops, { op: "move", from: "glossary", to: "reference/glossary" }] });
  assert.equal(g.metrics.efficiency.unnecessary_writes, 1);
  assert.equal(g.metrics.others_mutated, 1);
  const w01 = solve("W01", { edit: (ops) => [...ops, { op: "move", from: "glossary", to: "engineering/glossary" }] });
  assert.equal(w01.metrics.efficiency.unnecessary_writes, 0, "a full review's move is not a write");
});
