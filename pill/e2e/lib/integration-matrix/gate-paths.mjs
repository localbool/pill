#!/usr/bin/env node
// Which changes make a release run the integration connect matrix
// (scripts/release-connect-matrix-gate.sh). A change to a built-in's
// manifest, the hub's or node's integration code, the integrations wire model,
// a hosted server's sign-in, the plugin installer, Pill's own helper programs,
// the record's integration rows, the way in, Settings → Integrations (and its
// styles), or the gate's own harness runs it; anything else (docs, styles
// elsewhere, other crates) skips it.
//
// Paths are from the repository's root (`git diff --name-only`), e.g.
// `pill/crates/hub/src/integrations.rs`; a path from the inner `pill/` folder
// (`crates/hub/src/integrations.rs`) is read as under it. A trigger matches
// itself, anything under it (`…/integrations/x.rs`) and a file of its name
// (`…/integrations.rs`, `…/Integrations.tsx`): case does not matter. A
// `git diff --name-status` line counts by its paths (both, for a rename).
//
//   node pill/e2e/lib/integration-matrix/gate-paths.mjs \
//     [--changed-paths BASE..HEAD [--repo DIR]] [--files a,b] [--stdin] [--force]
//
// Prints the decision as one JSON line: { run, reason, files, matched }.
// Exits 0 on a decision (run or skip), 2 on a bad call.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The trigger paths, from the repository's root. */
export const TRIGGER_PATHS = Object.freeze([
  "pill/plugins/integrations",
  "pill/crates/hub/src/integrations",
  "pill/crates/hub/src/way_in.rs",
  "pill/crates/node/src/integrations",
  "pill/crates/plugin/src/integration",
  "pill/crates/plugin/src/installer",
  // The node's BUILT_IN_HELPERS, each by name: the channels' programs beside them (pill-telegram, …) go with the hub,
  // and neither tier runs one.
  "pill/crates/plugin/src/bin/pill-quickbooks.rs",
  "pill/crates/plugin/src/bin/pill-zoho-cliq.rs",
  "pill/crates/record/src/reduce/integrations",
  "pill/client/app/src/settings/integrations",
  // The integrations wire model: the commands Tier 1 drives, the rows both tiers read.
  "pill/crates/proto/src/integrations.rs",
  "pill/crates/proto/src/integrations_exec.rs",
  // What each release track offers: a sign-in moved to another track is tried there (`trackFeatures`).
  "pill/crates/proto/src/features.rs",
  // A hosted server's sign-in from Settings → Integrations, and each check's result.
  "pill/crates/hub/src/remote_mcp_oauth.rs",
  // Every `.um-int-*` element Tier 2 measures.
  "pill/client/app/src/design/integrations.css",
  // The gate's own harness: a change to it is proved by running it.
  "pill/e2e/integration-connect-matrix.mjs",
  "pill/e2e/integration-connect-ui-matrix.mjs",
  "pill/e2e/lib/integration-matrix",
  "pill/e2e/scripts/release-connect-matrix-gate.sh",
  "pill/client/app/test/integrations-live-node.mjs",
]);

/** A `git diff --name-status` line's status: `M`, `A`, `R100`, `C075`, … and its tab. */
const NAME_STATUS = /^[ACDMRTUX]\d*\t/;

export const SKIP_MESSAGE = "skip: no integration/auth/setup-sheet/node-runner changes";

/** A path as the repository's root names it: forward slashes, no `./`, under `pill/`. */
export function normalizePath(p) {
  let s = String(p ?? "").trim().replace(/\\/g, "/");
  // A `git diff --name-status` line keeps only its (last: a rename's new) path; a quoted one, what is inside.
  if (NAME_STATUS.test(s)) s = s.replace(NAME_STATUS, "").split("\t").at(-1).trim();
  s = s.replace(/^"(.*)"$/, "$1");
  while (s.startsWith("./")) s = s.slice(2);
  s = s.replace(/^\/+/, "").replace(/\/+/g, "/");
  if (!s) return "";
  if (!/^pill\//i.test(s)) s = `pill/${s}`;
  return s;
}

/** The trigger a path falls under, or null. */
export function matchTrigger(path) {
  const p = normalizePath(path).toLowerCase();
  if (!p) return null;
  for (const t of TRIGGER_PATHS) {
    const tl = t.toLowerCase();
    if (p === tl || p.startsWith(`${tl}/`)) return t;
    // A file named for it: `integrations.rs` beside `integrations/`, `Integrations.tsx`.
    if (p.startsWith(`${tl}.`) && !p.slice(tl.length + 1).includes("/")) return t;
  }
  return null;
}

/**
 * Lines of a file list (newline, comma or NUL separated), blanks and `#` comments dropped. A `git diff --name-status`
 * line gives its paths: both of a rename or copy, so a file moved off a trigger path still counts.
 */
export function parseFileList(text) {
  return String(text ?? "")
    .split(/[\n\r,\0]+/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"))
    .flatMap((s) => (NAME_STATUS.test(s) ? s.replace(NAME_STATUS, "").split("\t").map((x) => x.trim()).filter(Boolean) : [s]));
}

/** The decision: `{ run, reason, files, matched: [{ path, trigger }] }`. */
export function decide({ files = [], force = false } = {}) {
  const uniq = [...new Set(files.map(normalizePath).filter(Boolean))];
  const matched = uniq.map((path) => ({ path, trigger: matchTrigger(path) })).filter((m) => m.trigger);
  if (force) return { run: true, reason: "forced", files: uniq.length, matched };
  if (matched.length) return { run: true, reason: `${matched.length} integration path(s) changed`, files: uniq.length, matched };
  return { run: false, reason: SKIP_MESSAGE, files: uniq.length, matched };
}

/** The files a `BASE..HEAD` (or `BASE...HEAD`) range changes, by `git diff --name-only`. */
export function changedPaths(range, repo = process.cwd()) {
  if (!/^[^\s-][^\s]*\.\.\.?[^\s]+$/.test(String(range ?? ""))) throw new Error(`--changed-paths wants BASE..HEAD, got ${JSON.stringify(range)}`);
  const out = execFileSync("git", ["-C", repo, "diff", "--name-only", "--no-renames", range, "--"], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  return parseFileList(out.toString());
}

export function parseArgs(argv) {
  const o = { range: null, repo: null, files: [], stdin: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, null];
    const val = () => {
      const v = inline ?? argv[++i];
      if (v == null) throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--changed-paths": o.range = val(); break;
      case "--repo": o.repo = val(); break;
      case "--files": o.files.push(...parseFileList(val())); break;
      case "--stdin": o.stdin = true; break;
      case "--force": o.force = true; break;
      default: throw new Error(`unknown flag ${a}`);
    }
  }
  if (!o.force && !o.range && !o.stdin && !o.files.length) throw new Error("give --changed-paths BASE..HEAD, --files a,b, --stdin or --force");
  return o;
}

export function main(argv = process.argv.slice(2), { stdinText = null } = {}) {
  const o = parseArgs(argv);
  const files = [...o.files];
  if (o.range) files.push(...changedPaths(o.range, o.repo ?? process.cwd()));
  if (o.stdin) files.push(...parseFileList(stdinText ?? readFileSync(0, "utf8")));
  return decide({ files, force: o.force });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(main()));
  } catch (e) {
    console.error(`[gate-paths] ${e.message}`);
    process.exit(2);
  }
}
