// The run's structured scorecard: 8 categories of checks, each pass, fail or
// skip (a skip always carries its reason), plus the orphan sweep and the
// secret audit. Written as scorecard.json and scorecard.md; every string
// passes through the secret box before it is written or printed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CATEGORIES = [
  { id: 1, key: "conformance", title: "Protocol conformance" },
  { id: 2, key: "heavy-jobs", title: "Heavy jobs (+ size / GPU bounds)" },
  { id: 3, key: "thread-lifecycle", title: "Full cloud thread lifecycle" },
  { id: 4, key: "idle-resume", title: "Idle stop/pause & warm resume" },
  { id: 5, key: "warm-bases", title: "Warm bases" },
  { id: 6, key: "security", title: "Security & isolation" },
  { id: 7, key: "chaos", title: "Chaos, concurrency & failover" },
  { id: 8, key: "ui-hook", title: "UI setup & lifecycle hook" },
];

/** Thrown by a check to say it was skipped, and why. */
export class Skip extends Error {
  constructor(reason, detail = "") {
    super(detail || reason);
    this.reason = reason;
    this.detail = detail;
  }
}
export const skip = (reason, detail = "") => {
  throw new Skip(reason, detail);
};

/**
 * Skips that never fail a --strict run: what the
 * provider does not declare or support, what is opt-in, what only the mock
 * can force, what waits on Wave SP-0b, category 3's harness checks left off
 * (`--cat3-harness off`) or asked scripted of a real provider, and a static
 * run's lifecycle.
 */
export const EXPECTED_SKIP_REASONS = ["not_declared", "not_supported_by_provider", "opt_in", "live_not_forceable", "pending_sp0b", "needs_live_harness", "scripted_harness_mock_only", "hub_plugin_test_secret_env_gap", "static_only", "mock_endpoint_not_https"];
export const EXPECTED_SKIPS = new RegExp(`^(${EXPECTED_SKIP_REASONS.join("|")})$`);

export function createScorecard({ runId, mode, plugin, providerId, secrets, log = () => {} }) {
  const startedAt = new Date().toISOString();
  const cats = new Map();
  const card = {
    runId,
    mode,
    startedAt,
    sweep: [],
    notes: [],
    environment: {},
    aborted: null,
    category(id) {
      const meta = CATEGORIES.find((c) => c.id === id);
      if (!cats.has(id)) {
        const checks = [];
        const metrics = {};
        const cat = {
          ...meta,
          checks,
          metrics,
          metric(k, v) {
            metrics[k] = v;
          },
          /** Runs one check: `fn` returns a detail string or `{ detail, data }`; throws to fail, or `skip()`. */
          async check(name, fn) {
            const t0 = Date.now();
            let row;
            // Once the run is aborting, no further check starts: it is recorded as cut short.
            if (card.aborted) {
              row = secrets.redactDeep({ name, status: "skip", reason: "aborted", detail: `not started: the run was aborted by ${card.aborted}`, ms: 0 });
              checks.push(row);
              log(`  skip ${meta.id}.${name} [aborted]`);
              return row;
            }
            try {
              const r = await fn();
              const detail = typeof r === "string" ? r : (r?.detail ?? "");
              row = { name, status: "pass", detail, ...(r?.data ? { data: r.data } : {}) };
            } catch (e) {
              if (e instanceof Skip) row = { name, status: "skip", reason: e.reason, detail: e.detail };
              else row = { name, status: "fail", detail: String(e?.message ?? e) };
            }
            row.ms = Date.now() - t0;
            row = secrets.redactDeep(row);
            checks.push(row);
            log(`  ${row.status === "pass" ? "pass" : row.status === "skip" ? "skip" : "FAIL"} ${meta.id}.${name}${row.reason ? ` [${row.reason}]` : ""}${row.detail ? `: ${row.detail}` : ""}`);
            return row;
          },
          skipAll(names, reason, detail) {
            for (const name of names) {
              const row = secrets.redactDeep({ name, status: "skip", reason, detail, ms: 0 });
              checks.push(row);
              log(`  skip ${meta.id}.${name} [${reason}]${detail ? `: ${detail}` : ""}`);
            }
          },
        };
        cats.set(id, cat);
      }
      return cats.get(id);
    },
    result({ strict = false } = {}) {
      const categories = CATEGORIES.map((c) => {
        const cat = cats.get(c.id);
        if (!cat) return { ...c, status: "not_run", checks: [], metrics: {} };
        const s = summarize(cat.checks, strict);
        // A category the abort cut short is never a pass, whatever its first checks said.
        if (card.aborted && !cat.completed && s.status !== "fail") s.status = "aborted";
        return { id: c.id, key: c.key, title: c.title, status: s.status, counts: s.counts, metrics: cat.metrics, checks: cat.checks };
      });
      const sweepOk = card.sweep.every((s) => s.ok);
      const leaks = plugin?.stats?.leaks ?? [];
      const failed = categories.some((c) => c.status === "fail" || c.status === "aborted");
      const overallPass = !failed && sweepOk && !card.aborted && card.sweep.length > 0;
      return secrets.redactDeep({
        suite: "pill-sandbox-provider-suite",
        version: 1,
        runId,
        prefix: `pill-e2e-${runId}`,
        mode,
        providerId,
        plugin: plugin?.program ?? null,
        describedName: plugin?.described?.name ?? null,
        startedAt,
        endedAt: new Date().toISOString(),
        strict,
        overallPass,
        aborted: card.aborted,
        categories,
        sweep: card.sweep,
        secretAudit: { valuesTracked: secrets.size, leaks, pluginCalls: plugin?.stats?.calls ?? 0 },
        // The slowest call of each command, in ms, against the hub's own limits (lib/plugin.mjs hubWithin).
        pluginTimings: plugin?.stats?.slowest ?? {},
        environment: card.environment,
        notes: card.notes,
      });
    },
    write(outDir, opts = {}) {
      mkdirSync(outDir, { recursive: true });
      const r = card.result(opts);
      const json = join(outDir, "scorecard.json");
      const md = join(outDir, "scorecard.md");
      writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
      writeFileSync(md, secrets.redact(markdown(r)));
      return { json, md, result: r };
    },
  };
  return card;
}

function summarize(checks, strict) {
  const counts = { pass: 0, fail: 0, skip: 0 };
  let unexpectedSkip = false;
  for (const c of checks) {
    counts[c.status]++;
    if (c.status === "skip" && !EXPECTED_SKIPS.test(c.reason ?? "")) unexpectedSkip = true;
  }
  const status = counts.fail || (strict && unexpectedSkip) ? "fail" : counts.pass ? (counts.skip ? "pass_with_skips" : "pass") : "skip";
  return { status, counts };
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300);

export function markdown(r) {
  const icon = (s) => ({ pass: "✅", pass_with_skips: "✅", fail: "❌", skip: "⏭️", not_run: "—", aborted: "🛑" })[s] ?? s;
  const lines = [];
  lines.push(`# Sandbox provider suite: ${r.describedName ?? r.providerId ?? "plugin"} (${r.mode})`);
  lines.push("");
  lines.push(`**${r.overallPass ? "PASS" : "FAIL"}** · run \`${r.runId}\` · prefix \`${r.prefix}\` · ${r.startedAt} → ${r.endedAt}${r.aborted ? ` · aborted by ${r.aborted}` : ""}`);
  lines.push("");
  lines.push("| # | Category | Status | Pass | Fail | Skip |");
  lines.push("|---|---|---|---|---|---|");
  for (const c of r.categories) lines.push(`| ${c.id} | ${c.title} | ${icon(c.status)} ${c.status} | ${c.counts?.pass ?? 0} | ${c.counts?.fail ?? 0} | ${c.counts?.skip ?? 0} |`);
  lines.push("");
  lines.push("## Orphan sweep");
  lines.push("");
  if (!r.sweep.length) lines.push("❌ The sweep did not run.");
  for (const s of r.sweep) {
    for (const u of s.unverified ?? []) lines.push(`- ❌ **${s.plugin}** UNVERIFIED: ${cell(u)}`);
    lines.push(`- ${s.ok ? "✅" : "❌"} **${s.plugin}**${s.verifyOnly ? " (verify only)" : ""}: sandboxes found ${s.sandboxes.found.length}, destroyed ${s.sandboxes.destroyed.length}, already gone ${s.sandboxes.alreadyGone?.length ?? 0}, remaining **${s.sandboxes.remaining.length}**; warm bases found ${s.warm.found.length}, deleted ${s.warm.deleted.length}, remaining **${s.warm.remaining.length}**${s.sandboxes.remaining.length || s.warm.remaining.length ? ` — ORPHANS: ${[...s.sandboxes.remaining, ...s.warm.remaining].join(", ")}` : ""}`);
    for (const e of s.errors.slice(0, 5)) lines.push(`  - ${cell(e)}`);
  }
  lines.push("");
  lines.push(`## Secret audit\n\n${r.secretAudit.leaks.length ? `❌ ${r.secretAudit.leaks.length} call(s) printed a secret back: ${r.secretAudit.leaks.map((l) => `${l.command} (${l.where})`).join(", ")}` : "✅ No secret printed back"} · ${r.secretAudit.valuesTracked} value(s) tracked across ${r.secretAudit.pluginCalls} plugin calls.`);
  for (const c of r.categories) {
    lines.push("");
    lines.push(`## ${c.id}. ${c.title} — ${icon(c.status)} ${c.status}`);
    if (!c.checks.length) continue;
    lines.push("");
    lines.push("| Check | Status | ms | Detail |");
    lines.push("|---|---|---|---|");
    for (const k of c.checks) lines.push(`| ${cell(k.name)} | ${icon(k.status)} ${k.status}${k.reason ? ` (${cell(k.reason)})` : ""} | ${k.ms ?? ""} | ${cell(k.detail)} |`);
    const m = Object.entries(c.metrics ?? {});
    if (m.length) lines.push("", `Metrics: ${m.map(([k, v]) => `\`${k}\`=${typeof v === "object" ? JSON.stringify(v) : v}`).join(", ")}`);
  }
  if (r.notes?.length) {
    lines.push("", "## Notes", "");
    for (const n of r.notes) lines.push(`- ${cell(n)}`);
  }
  lines.push("");
  return lines.join("\n");
}
