// Track B held-out variants: one noun-swapped private variant per public
// scenario, kept out of the repository (way/heldout/*.private.mjs, git-
// ignored) so no prompt tuning ever sees it. A held-out pair grades under
// `B.HELDOUT.Pnn.FIRE|HOLD` (never a public criterion), carries
// `heldout: true` (the runner scores it apart, `report.judgment.heldout`),
// rotates in its own family (`B.HELDOUT.<primitive>`: a quick run's public
// pairs are the same with or without it), and B.HELDOUT compares the two scores.
//
// `heldoutPair(pair, swaps)` makes the variant from a public pair's spec;
// `loadHeldout(registry)` adds every private file's SCENARIOS to a registry.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pairScenarios } from "./build.mjs";

/** Where the private held-out files live (way/heldout/). */
export const HELDOUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "heldout");

/** The suffix of a private held-out file (git-ignored). */
export const PRIVATE_SUFFIX = ".private.mjs";

const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `text` with each `[from, to]` swap applied as a whole-word, case-aware
 * replacement (a capitalized match gets a capitalized replacement).
 */
export function swapNouns(text, swaps) {
  let out = String(text);
  for (const [from, to] of swaps) {
    out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escape(from)}(?![A-Za-z0-9])`, "gi"), (m) => (m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to));
  }
  return out;
}

const swapSay = (say, swaps) => (typeof say === "string" ? swapNouns(say, swaps) : Object.fromEntries(Object.entries(say).map(([v, t]) => [v, swapNouns(t, swaps)])));
const swapVariant = (v, swaps) => ({
  ...v,
  ...(v.request ? { request: swapNouns(v.request, swaps) } : {}),
  ...(v.turns ? { turns: v.turns.map((t) => ({ ...t, say: swapSay(t.say, swaps), ...(t.request ? { request: swapNouns(t.request, swaps) } : {}) })) } : {}),
  ...(v.sessions ? { sessions: v.sessions.map((s) => s.map((t) => ({ ...t, say: swapSay(t.say, swaps), ...(t.request ? { request: swapNouns(t.request, swaps) } : {}) }))) } : {}),
});

/**
 * The held-out variant of a public pair spec (scenarios/judgment/pairs.mjs
 * `PAIRS` entry): every text noun-swapped by `swaps` (`[[from, to]...]`),
 * or replaced outright by `override` (`{ fire, hold }` variants). Answers
 * the pair's two scenarios, `heldout: true`.
 */
export function heldoutPair(pair, swaps = [], { override = {}, canary = null } = {}) {
  const fire = override.fire ?? swapVariant(pair.fire, swaps);
  const hold = override.hold ?? swapVariant(pair.hold, swaps);
  return pairScenarios({ ...pair, fire, hold, heldout: true, canary: canary ?? pair.canary ?? null });
}

/**
 * Adds every private held-out file in `dir` (`*.private.mjs`, each
 * exporting SCENARIOS) to `registry`; a scenario not marked `heldout` is
 * refused, so a private file can never move a public score. Answers how
 * many were added (0 when there are none, as in a public checkout).
 */
export async function loadHeldout(registry, { dir = HELDOUT_DIR } = {}) {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(PRIVATE_SUFFIX)).sort()) {
    const mod = await import(pathToFileURL(join(dir, f)).href);
    if (!Array.isArray(mod.SCENARIOS)) throw new Error(`heldout/${f} exports no SCENARIOS array`);
    for (const s of mod.SCENARIOS) if (!s.heldout) throw new Error(`heldout/${f}: ${s.id} is not marked heldout`);
    registry.add(mod.SCENARIOS);
    n += mod.SCENARIOS.length;
  }
  return n;
}
