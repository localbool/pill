import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FAIL, LaneRecorder, PASS, expectedSkip, finalizeReport, newReport, renderHtml, validateReport, writeReport } from "../lib/report.mjs";

function sample({ laneFail = false, isoPass = true } = {}) {
  const r = newReport({ runId: "e2e-test", mode: "fast", plan: { lanes: [1, 7] } });
  const l1 = new LaneRecorder(1, "Clean-room setup & connection");
  l1.pass("explicit-start", "up");
  if (laneFail) l1.fail("first-project-thread-turn", "no turn");
  l1.skip("hub-mobility", "skipped_pending_slice_d", "waits for D");
  l1.metric("coldStartMs", 412);
  const l7 = new LaneRecorder(7, "Version upgrade slot");
  l7.setStatus("dormant_pre_v1", "no --upgrade-from");
  r.lanes.push(l1.toJSON(), l7.toJSON());
  r.harnesses.push({ id: "codex", status: "skipped_no_fixture_account", cells: {} }, { id: "claude-code", status: PASS, cells: { model: PASS, compaction: FAIL, editRerun: "skipped_pending_slice_f" } });
  r.visualChecks.screenshots.push({ screen: "home", viewport: "390x844", theme: "dark", path: "screenshots/a b.png" }, { screen: "evil", viewport: "x", theme: "y", path: "https://evil.example/x.png" });
  r.scaleMetrics.S = { writeToClientP95Ms: 41.2, livePieceP95Ms: 30, hubRssPeakMiB: 210, status: PASS };
  r.isolationProof = { mode: "strict", pass: isoPass, created: isoPass ? 0 : 1, modified: 0, removed: 0, violations: isoPass ? [] : [{ change: "created", path: "/h/.claude/x" }], noise: 0, dirs: {} };
  return finalizeReport(r);
}

test("a finished report matches the schema", () => {
  const r = sample();
  assert.deepEqual(validateReport(r), []);
  assert.equal(r.overallPass, true);
  for (const k of ["runId", "mode", "startedAt", "finishedAt", "lanes", "harnesses", "scaleMetrics", "uiMetrics", "visualChecks", "mobileChecks", "isolationProof", "overallPass"]) assert.ok(k in r, k);
});

test("a failed lane or a failed isolation proof fails the run; an expected skip never does", () => {
  assert.equal(sample({ laneFail: true }).overallPass, false);
  assert.equal(sample({ isoPass: false }).overallPass, false);
  // Lane 7 dormant and a slice not landed (no capability present) are expected, so --strict passes.
  const strict = finalizeReport(sample(), { strict: true });
  assert.deepEqual(strict.summary.skipped, [7]);
  assert.deepEqual(strict.summary.unexpectedSkips.filter((u) => u.where.startsWith("lane")), []);
});

// Test 4 (P1-8): --strict fails on an unexpected skip at lane, check or harness-cell level, never on an expected one.
test("--strict: expected skips pass, unexpected check-level and cell-level skips fail", () => {
  const base = () => {
    const r = sample();
    r.harnesses = [];
    return r;
  };
  assert.equal(finalizeReport(base(), { strict: true }).overallPass, true);
  // A check skipped for a reason that means something did not run.
  const check = base();
  check.lanes[0].checks.push({ name: "taste-inspect", status: "skipped_tool_not_installed", ms: 0 });
  assert.equal(finalizeReport(check, { strict: false }).overallPass, true);
  const c = finalizeReport(check, { strict: true });
  assert.equal(c.overallPass, false);
  assert.ok(c.summary.unexpectedSkips.some((u) => u.name === "taste-inspect"));
  // A harness cell skipped.
  const cell = base();
  cell.harnesses = [{ id: "claude-code", status: PASS, cells: { model: PASS, thinking: "skipped_no_thinking_pieces", editRerun: "skipped_pending_slice_f" } }];
  const h = finalizeReport(cell, { strict: true });
  assert.equal(h.overallPass, false);
  assert.deepEqual(h.summary.unexpectedSkips.map((u) => u.name), ["thinking"]);
  // A pending slice whose gate IS present is unexpected; live-only is unexpected in a --live run.
  const pending = base();
  pending.capabilities = { mobility: { slice: "d", present: true } };
  assert.equal(finalizeReport(pending, { strict: true }).overallPass, false);
  const liveOnly = base();
  liveOnly.plan.live = true;
  liveOnly.lanes[0].checks.push({ name: "ui-scale", status: "skipped_live_only", ms: 0 });
  assert.equal(finalizeReport(liveOnly, { strict: true }).overallPass, false);
  const fastOnly = base();
  fastOnly.lanes[0].checks.push({ name: "ui-scale", status: "skipped_live_only", ms: 0 });
  assert.equal(finalizeReport(fastOnly, { strict: true }).overallPass, true);
  // An unexpected lane-level skip.
  const lane = base();
  const l6 = new LaneRecorder(6, "Mobile");
  l6.setStatus("skipped_no_mobile_artifact", "none");
  lane.lanes.push(l6.toJSON());
  assert.equal(finalizeReport(lane, { strict: true }).overallPass, false);
  // A gate-named pending check is judged by that gate.
  assert.equal(expectedSkip("skipped_pending_slice_e", { capabilities: { lines: { slice: "e", present: false } }, gate: "lines" }), true);
  assert.equal(expectedSkip("skipped_pending_slice_e", { capabilities: { lines: { slice: "e", present: true } }, gate: "lines" }), false);
  assert.equal(expectedSkip("dormant_pre_v1"), true);
  assert.equal(expectedSkip("skipped_no_runner"), false);
});

test("an aborted run never passes; a warn check does not fail its lane", () => {
  const r = sample();
  r.aborted = "SIGINT";
  assert.equal(finalizeReport(r).overallPass, false);
  const l = new LaneRecorder(5, "v");
  l.pass("a");
  l.checks.push({ name: "taste-inspect", status: "warn", ms: 0 });
  assert.equal(l.toJSON().status, PASS);
});

test("report.html embeds small screenshots as data URIs, standing alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-e2e-report-shots-"));
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a80000000049454e44ae426082", "hex");
  writeFileSync(join(dir, "s.png"), png);
  const r = sample();
  r.visualChecks.screenshots = [{ screen: "home", viewport: "390x844", theme: "dark", path: join(dir, "s.png") }];
  const html = renderHtml(r, dir);
  assert.match(html, /src="data:image\/png;base64,iVBORw0KGgo/);
  rmSync(dir, { recursive: true, force: true });
});

test("the schema check catches a broken report", () => {
  const r = sample();
  r.lanes[0].status = "kinda";
  r.lanes.push({ id: 9, name: "x", status: PASS, checks: [] });
  r.overallPass = "yes";
  const errors = validateReport(r);
  assert.ok(errors.some((e) => e.includes("lanes[0].status")));
  assert.ok(errors.some((e) => e.includes("lanes[2].id")));
  assert.ok(errors.some((e) => e.startsWith("overallPass")));
});

test("report.html stands on its own: no script, no external font, style or picture", () => {
  const html = renderHtml(sample(), "/out");
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<link/i);
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /url\(\s*['"]?https?:/i);
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']?(https?:)?\/\//i);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /width=device-width/);
  assert.match(html, /screenshots\/a%20b\.png/);
  assert.doesNotMatch(html, /evil\.example/);
});

test("report.html escapes what it shows", () => {
  const r = sample();
  r.lanes[0].checks.push({ name: "<img src=x onerror=alert(1)>", status: FAIL, detail: "\"quoted\" & <b>" });
  const html = renderHtml(r);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("writeReport writes both files and marks a schema failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-e2e-report-test-"));
  const ok = writeReport(dir, sample());
  assert.deepEqual(ok.errors, []);
  assert.equal(JSON.parse(readFileSync(ok.json, "utf8")).runId, "e2e-test");
  assert.match(readFileSync(ok.html, "utf8"), /pill-e2e · fast/);
  const bad = sample();
  bad.lanes = "nope";
  const w = writeReport(dir, bad);
  assert.ok(w.errors.length > 0);
  assert.equal(JSON.parse(readFileSync(w.json, "utf8")).overallPass, false);
  rmSync(dir, { recursive: true, force: true });
});

test("a lane's status follows its checks", () => {
  const a = new LaneRecorder(3, "x");
  a.skip("f", "skipped_pending_slice_e");
  assert.equal(a.toJSON().status, "skipped_pending_slice_e");
  a.pass("g");
  assert.equal(a.toJSON().status, PASS);
  a.fail("h", "bad");
  assert.equal(a.toJSON().status, FAIL);
  const b = new LaneRecorder(2, "y");
  b.plan("p");
  assert.equal(b.toJSON().status, "planned");
});
