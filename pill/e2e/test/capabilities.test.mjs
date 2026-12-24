import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GATES, detectCapabilities, pendingStatus } from "../lib/capabilities.mjs";
import { FEATURES } from "../lanes/lane3-features.mjs";
import { checkSlos, dist, fps } from "../lib/stats.mjs";
import { fixtureSlots, redact, slotPrefix } from "../lib/secrets.mjs";

const TODAY = ["project.create", "thread.create", "thread.send", "playbook.create", "playbook.copy", "outcome.create", "item.file", "outcome.state", "ask.raise", "ask.answer", "thread.steer", "thread.interrupt", "hub.local_node", "workspace.move_hub", "workspace.set_hub_node"];

test("today's hub: baseline gates on, later slices pending by slice", () => {
  const c = detectCapabilities({ commands: TODAY, status: { revision: 1 } }, {});
  assert.equal(c.core_record.present, true);
  assert.equal(c.playbooks.present, true);
  assert.equal(c.local_node.present, true);
  assert.equal(c.mobility.present, false);
  assert.equal(pendingStatus(c.mobility), "skipped_pending_slice_d");
  assert.equal(pendingStatus(c.lines), "skipped_pending_slice_e");
  assert.equal(pendingStatus(c.comments), "skipped_pending_slice_f");
  assert.equal(pendingStatus(c.wire_version), "skipped_pending_slice_c1");
});

test("a slice's commands landing turn its gate on, by any of its names", () => {
  const c = detectCapabilities({ commands: [...TODAY, "workspace.set_default_node", "node.pause", "hub.drain"], status: { wire_version: 2 } }, {});
  assert.equal(c.mobility.present, true);
  assert.equal(c.hot_reload.present, true);
  assert.equal(c.wire_version.present, true);
});

test("PILL_E2E_ASSUME and PILL_E2E_CAPS_FILE", () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-e2e-caps-"));
  const file = join(dir, "caps.json");
  writeFileSync(file, JSON.stringify({ lines: { slice: "e", allOf: [["assistant.line_add"]] } }));
  const c = detectCapabilities({ commands: [...TODAY, "assistant.line_add"] }, { PILL_E2E_ASSUME: "comments", PILL_E2E_CAPS_FILE: file });
  assert.equal(c.comments.present, true);
  assert.equal(c.comments.via, "PILL_E2E_ASSUME");
  assert.equal(c.lines.present, true);
});

test("stats: percentiles, frame rate, SLOs", () => {
  const d = dist([10, 20, 30, 40, 1000, NaN]);
  assert.equal(d.n, 5);
  assert.equal(d.p50, 30);
  assert.equal(d.max, 1000);
  const f = fps([16.7, 16.7, 16.7, 60]);
  assert.equal(f.longFrames, 1);
  assert.ok(f.fps > 30 && f.fps < 60);
  const broken = checkSlos({ a: 60, b: 50 }, [{ metric: "a", op: "<", limit: 50 }, { metric: "b", op: ">=", limit: 55 }, { metric: "c", op: "<", limit: 1, required: true }]);
  assert.deepEqual(broken.map((x) => x.metric), ["a", "b", "c"]);
});

test("fixture slots never show a secret, and redaction takes it out of text", () => {
  const env = { PILL_E2E_CLAUDE_CODE_CREDENTIAL: "sk-ant-supersecretvalue123", PILL_E2E_ANTIGRAVITY_CREDENTIAL_2: "second-secret-xyz" };
  assert.equal(slotPrefix("acp.kimi"), "PILL_E2E_ACP_KIMI");
  const s = fixtureSlots("claude-code", env, { useKeychain: false });
  assert.deepEqual(s.found, ["credential"]);
  assert.doesNotMatch(JSON.stringify(s), /supersecret/);
  assert.equal(s.value("credential"), "sk-ant-supersecretvalue123");
  assert.doesNotMatch(redact("account.add refused for sk-ant-supersecretvalue123", [s]), /supersecret/);
  const g = fixtureSlots("antigravity", env, { useKeychain: false });
  assert.equal(g.accounts, 1);
  assert.deepEqual(g.found, ["credential2"]);
});

// Test 6 (P1-9): against the commands dc7221646's hub answers, no baseline feature is pending.
test("dc7221646 snapshot: every baseline gate is present, and no Lane 3 baseline feature is skipped as pending", () => {
  const snap = JSON.parse(readFileSync(new URL("./fixtures/baseline-commands.json", import.meta.url), "utf8"));
  assert.equal(snap.commit, "dc7221646");
  assert.ok(snap.commands.length > 200);
  const caps = detectCapabilities({ commands: snap.commands, reads: snap.reads, status: {} }, {});
  const baseline = Object.entries(GATES).filter(([, g]) => g.slice === "baseline").map(([k]) => k);
  assert.deepEqual(baseline.filter((k) => !caps[k].present), []);
  const pending = FEATURES.filter((f) => GATES[f.gate].slice === "baseline" && !caps[f.gate].present).map((f) => f.key);
  assert.deepEqual(pending, []);
  // The baseline checks Lane 3 runs today.
  for (const k of ["routines", "queue-edit", "hub-move", "channel-roundtrip", "webhook-routines", "pages"]) {
    const f = FEATURES.find((x) => x.key === k);
    assert.ok(f, k);
    assert.equal(GATES[f.gate].slice, "baseline", k);
    assert.equal(caps[f.gate].present, true, k);
  }
  // Lines wait only for Slice E's rename; channels and contacts are baseline.
  assert.equal(caps.lines.present, false);
  assert.equal(caps.channels.present, true);
});
