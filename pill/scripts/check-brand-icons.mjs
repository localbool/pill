#!/usr/bin/env node
// The brand icon gate: every check that Pill's icons and marks are drawn from their masters, in one run. A release
// (Redpill, stable, the mobile apps), CI's web job and the merge train all run this one, so none checks less than
// another. There is no way to skip a check: a violation is repaired, never shipped around.
//
//   node pill/scripts/check-brand-icons.mjs [--root <checkout>] [--json <file>]
//
//   --root <dir>   the checkout to check, by its own tools (default: the one this file is in)
//   --json <file>  also write { ok, checks: [{ name, ok, exit_code, duration_ms, fix }] }; exit_code is null for a
//                  check that could not run. A receipt already there is removed first, so a run cut short leaves none
//
// Needs Node 22.4 or newer alone: no npm install, no network, no Git. Every check runs, whatever failed before it.
// Exit 0: all pass; 1: a violation; 2: no violation found, but not everything could be checked (usage, a missing tool).
//
// A check passes only when it exits 0 and says so: several of these tools do nothing, and exit 0, when run by a path
// that is not their real one (through a symlink, as macOS's /var is), and `node --test` does the same inside another
// `node --test`. So the root and the temporary folder (where the icon tools' tests run copies of them) are their real
// paths, the test runner's mark is dropped, and silence is a failure.

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ICONS = "assets/brand/icon-system";
const REBUILD = `node ${ICONS}/tools/build.mjs --sprite`;

/** In order: what runs (from the root), what a pass says, and how a failure is repaired. */
const CHECKS = [
  { name: "icon masters keep the style's rules", files: [`${ICONS}/tools/check-icons.mjs`], fix: `redraw the masters named above in ${ICONS}` },
  { name: "sprite and editions are as their masters", files: [`${ICONS}/tools/build.mjs`], args: ["--check"], fix: `run \`${REBUILD}\` and commit what it writes` },
  {
    name: "every icon is drawn from a master",
    files: [`${ICONS}/tools/audit-icons.mjs`],
    args: ["--check-coverage"],
    fix: `use a sprite symbol in place of each drawing named above, or give it a master; what may stay outside is in ${ICONS}/inventory/outside-sprite.json, with its why`,
  },
  {
    name: "icon tools' and phone glyphs' tests",
    files: [`${ICONS}/tools/icon-tools.test.mjs`, "pill/mobile/scripts/sprite-glyph.test.mjs"],
    node: ["--test", "--test-reporter=tap"],
    says: /^# pass [1-9]/m,
    fix: "mend what the failing tests above name",
  },
  { name: "widget assets are current", files: ["pill/mobile/scripts/gen-widget-assets.mjs"], args: ["--check"], fix: "run `node pill/mobile/scripts/gen-widget-assets.mjs` and commit what it writes" },
  { name: "share assets are current", files: ["pill/mobile/scripts/gen-share-assets.mjs"], args: ["--check"], fix: "run `node pill/mobile/scripts/gen-share-assets.mjs` and commit what it writes" },
  { name: "integrations roster and icons are current", files: ["pill/client/app/tools/gen-integrations-roster.mjs"], args: ["--check"], fix: "run `node pill/client/app/tools/gen-integrations-roster.mjs` and commit what it writes" },
  { name: "every integration has a sound icon", files: ["pill/scripts/audit-integrations.mjs"], args: ["--offline", "--require-icons"], fix: "add or mend the icon.svg (or the manifest) of each integration marked invalid above" },
];
/** Far past the slowest check, so one that hangs is a failure and not a release that waits. */
const TIMEOUT_MS = 10 * 60_000;

function usage(why) {
  console.error(`check-brand-icons: ${why}\nusage: node pill/scripts/check-brand-icons.mjs [--root <checkout>] [--json <file>]`);
  process.exit(2);
}

let root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let json = null;
const argv = process.argv.slice(2);
while (argv.length) {
  const flag = argv.shift();
  if (flag !== "--root" && flag !== "--json") usage(`unknown argument: ${flag}`);
  const value = argv.shift();
  if (!value || value.startsWith("--")) usage(`${flag} needs a value`);
  if (flag === "--root") root = resolve(value);
  else json = resolve(value);
}
if (!existsSync(root)) usage(`--root ${root}: no such folder`);
root = realpathSync(root);
if (json) {
  try {
    rmSync(json, { force: true });
  } catch (e) {
    usage(`--json ${json}: ${e.message}`);
  }
}

// GITHUB_STEP_SUMMARY: the integrations audit would add its table of every integration to each job's summary.
const { NODE_TEST_CONTEXT: _, GITHUB_STEP_SUMMARY: __, ...env } = process.env;
try {
  env.TMPDIR = realpathSync(tmpdir());
} catch (e) {
  usage(`no temporary folder: ${e.message}`);
}

/** Runs one check; `why` is what is wrong when its exit code alone does not say. */
function run({ files, args = [], node = [], says = /\S/ }) {
  const missing = files.filter((f) => !existsSync(join(root, f)));
  if (missing.length) return { ok: false, exit_code: null, why: `not in ${root}: ${missing.join(", ")}`, output: "" };
  const r = spawnSync(process.execPath, [...node, ...files.map((f) => join(root, f)), ...args], { cwd: root, env, encoding: "utf8", maxBuffer: 2 ** 28, timeout: TIMEOUT_MS });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.error || r.status === null) return { ok: false, exit_code: null, why: `did not finish: ${r.error?.message ?? r.signal}`, output };
  if (r.status !== 0) return { ok: false, exit_code: r.status, why: `exit ${r.status}`, output };
  if (!says.test(r.stdout)) return { ok: false, exit_code: 0, why: "exited 0 without saying it checked anything", output };
  return { ok: true, exit_code: 0, why: "", output };
}

const results = CHECKS.map((check) => {
  const start = performance.now();
  const { why, output, ...r } = run(check);
  const duration_ms = Math.round(performance.now() - start);
  if (!r.ok && output.trim()) console.error(`\n--- ${check.name}\n${output.trimEnd()}\n---`);
  console.error(`${r.ok ? "ok  " : "FAIL"} ${check.name} (${duration_ms} ms)${why ? `: ${why}` : ""}`);
  return { name: check.name, ...r, duration_ms, fix: check.fix };
});

const failed = results.filter((r) => !r.ok);
const ok = failed.length === 0;
let code = ok ? 0 : failed.some((r) => r.exit_code !== null) ? 1 : 2;
if (json) {
  try {
    writeFileSync(json, `${JSON.stringify({ ok, checks: results }, null, 2)}\n`);
  } catch (e) {
    console.error(`check-brand-icons: the receipt could not be written: ${e.message}`);
    code ||= 2;
  }
}
if (ok) console.log(`brand icons: all ${results.length} checks pass`);
else {
  console.error(`\nbrand icons: ${failed.length} of ${results.length} checks failed; nothing ships until each is repaired:`);
  for (const r of failed) console.error(`  - ${r.name}\n      ${r.exit_code === null ? "it could not run: check a whole checkout, with every file above in it" : r.fix}`);
}
process.exitCode = code;
