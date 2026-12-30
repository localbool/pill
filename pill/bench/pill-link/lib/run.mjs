// What a run is called and what it was built from.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** A report's path without its ending. The suite is always in it: `run.sh all --run-id=x` gives both the same `runId`. */
export function resultBase({ out, suite, runId, started, commit }) {
  return join(out, runId ? `${runId}-${suite}` : `${started.toISOString().slice(0, 10)}-${suite}-${(commit ?? "unknown").slice(0, 7)}`);
}

/**
 * The pill-link the hub's relay client and the self-hosted relay are built from: `<commit>/<hash>`, the last upstream
 * commit the copy's README says it took, and the first of a SHA-256 over its crates, which are no commit's exactly.
 */
export function vendored(dir) {
  const taken = [...readFileSync(join(dir, "README.md"), "utf8").matchAll(/^## .*\(pill-link `([0-9a-f]{7,40})`\)/gm)].at(-1)?.[1] ?? "unknown";
  const hash = createHash("sha256");
  const files = readdirSync(join(dir, "crates"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(rs|toml)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .sort();
  for (const f of files) hash.update(`${f.slice(dir.length)}\0`).update(readFileSync(f)).update("\0");
  return `${taken}/${hash.digest("hex").slice(0, 12)}`;
}
