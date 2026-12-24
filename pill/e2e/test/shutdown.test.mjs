// Test 3 (P0-3): Ctrl-C in the middle of Lane 6 releases the Run Cloud
// sessions, writes the partial report, removes the sandbox and leaves no child
// alive, then exits 130.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeStubRunCloud } from "../lib/stubs.mjs";

const E2E = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(E2E, "bin/pill-e2e.mjs");
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

for (const sig of ["SIGINT", "SIGTERM"]) {
  test(`${sig} during Lane 6: sessions released, partial report written, sandbox removed, no child left`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "pill-e2e-sigint-"));
    const home = join(dir, "home");
    for (const d of [".claude", ".codex", ".gemini", ".config/opencode", ".config/muse"]) mkdirSync(join(home, d), { recursive: true });
    const rc = makeStubRunCloud(join(dir, "rc"), { hang: ["screenshot"] });
    const journey = join(dir, "journey.json");
    writeFileSync(journey, JSON.stringify([{ do: "shot", name: "long" }]));
    const out = join(dir, "out");
    const child = spawn(process.execPath, [BIN, "--lane", "6", "--isolation", "strict", "--out", out], {
      env: { ...process.env, PILL_E2E_REAL_HOME: home, PILL_E2E_KEYCHAIN: "0", PILL_E2E_RCSIM: rc.rcsim, PILL_E2E_RUNCLOUD: rc.runcloud, PILL_E2E_MOBILE_URL: "https://pill.invalid/e2e", PILL_E2E_MOBILE_JOURNEY: journey, PILL_E2E_RCSIM_HEARTBEAT_MS: "60000" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    const exited = new Promise((res) => child.on("exit", (code, signal) => res({ code, signal })));
    let pids = [];
    try {
    // Both platforms' screenshot steps are hanging: a session each is held.
    pids = await until(() => {
      const t = existsSync(rc.hangPid) ? readFileSync(rc.hangPid, "utf8").trim().split("\n").filter(Boolean).map(Number) : [];
      return t.length >= 2 ? t : null;
    }, 30_000, `both hanging steps (${stderr.slice(-400)})`);
    assert.ok(pids.every(alive));
    child.kill(sig);
    const r = await exited;
    assert.equal(r.code, sig === "SIGINT" ? 130 : 143, stderr.slice(-2000));
    const calls = readFileSync(rc.log, "utf8");
    assert.match(calls, /rcsim release sim_stub_ios/);
    assert.match(calls, /rcsim release sim_stub_android/);
    assert.match(calls, /rcsim list --json/);
    assert.equal(readFileSync(rc.sessions, "utf8").trim(), "", "every session the run made was released");
    const reportPath = join(out, "report.json");
    assert.ok(existsSync(reportPath), "the partial report was written");
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    assert.equal(report.aborted, sig);
    assert.equal(report.overallPass, false);
    const lane6 = report.lanes.find((l) => l.id === 6);
    assert.ok(lane6?.checks.some((c) => c.name === "aborted"), "the interrupted lane is in the report");
    assert.ok(report.environment.sandbox && !existsSync(report.environment.sandbox), "the sandbox was removed");
    await until(() => pids.every((p) => !alive(p)), 5_000, "the hanging children to die");
    } finally {
      // A failed assertion must not leave the run (or its stub children) behind.
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const p of pids) {
        try {
          process.kill(p, "SIGKILL");
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
