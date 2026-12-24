// What the categories share: making a tagged sandbox (always through the
// ledger, refused once the run is aborted), skipping on what a provider does
// not declare, and the hub-level preconditions.

import { readFileSync } from "node:fs";
import { createRunning } from "../lib/jobproto.mjs";
import { skip } from "../lib/scorecard.mjs";

/** `create` arguments for a base-tier sandbox tagged with the run's prefix (never a size, never a GPU). */
export function baseArgs(ctx, name, extra = []) {
  const args = ["--image", ctx.opts.image, "--thread", ctx.tag(name)];
  if (ctx.plugin.createOptions().includes("project")) args.push("--project", `${ctx.prefix}-project`);
  if (ctx.plugin.createOptions().includes("ttl")) args.push("--ttl", String(ctx.ttlS));
  return [...args, ...extra];
}

/**
 * Makes a running sandbox tagged `name`; refused once the run is aborted.
 * A plan that holds fewer sandboxes at once than a check needs (InstaBox's
 * Free plan: 1) answers `capacity_exhausted` while the run still holds
 * others: the provider's own limit, honestly told, so the check is skipped
 * (`not_supported_by_provider`) rather than failed. With nothing held, the
 * same answer still fails.
 */
export async function box(ctx, name, extra = [], plugin = ctx.plugin) {
  if (ctx.aborted) throw new Error("the run is aborting: no new sandbox");
  const args = plugin === ctx.plugin ? baseArgs(ctx, name, extra) : ["--image", ctx.opts.image, "--thread", ctx.tag(name), ...extra];
  try {
    const { id, answer } = await createRunning(plugin, args);
    return { id, answer };
  } catch (e) {
    const held = plugin === ctx.plugin ? (ctx.ledger?.live().length ?? 0) : 0;
    if (e?.code === "capacity_exhausted" && held > 0) {
      skip("not_supported_by_provider", `${name}: capacity_exhausted while the run holds ${held} other sandbox(es): the account's plan cannot hold this many at once`);
    }
    throw e;
  }
}

/** Destroys a sandbox (idempotent); the sweep catches whatever this misses. */
export async function drop(ctx, id, plugin = ctx.plugin) {
  if (!id) return;
  await plugin.call(["destroy", "--", id]).catch(() => {});
}

export const needField = (ctx, field) => {
  if (!ctx.plugin.fields()[field]) skip("not_declared", `the plugin does not declare fields.${field}`);
};
export const needCap = (ctx, cap) => {
  if (!ctx.plugin.capabilities()[cap]) skip("not_declared", `the plugin does not declare capabilities.${cap}`);
};
export const needCreate = (ctx, opt) => {
  if (!ctx.plugin.createOptions().includes(opt)) skip("not_declared", `the plugin's create does not take --${opt}`);
};
export const needLifecycle = (ctx) => {
  if (ctx.mode === "static") skip("static_only", "a --plugin run without --live makes no sandbox (no spend): pass --live");
};
/**
 * The test hub's preconditions. `creates` (the default): the check makes a
 * sandbox through the hub, so it never runs in a static run, whose hub
 * holds no key either.
 */
export const needHub = (ctx, { node = false, creates = true } = {}) => {
  if (creates) needLifecycle(ctx);
  if (!ctx.hub) skip(ctx.hubWhy?.reason ?? "needs_hub_build", ctx.hubWhy?.detail ?? "no isolated test hub");
  if (node && !ctx.hubBuild?.node) skip("needs_pill_node_build", "pill-node is not in --bin-dir: jobs and threads need the hub's local node");
};
export const needMock = (ctx, what) => {
  if (!ctx.mock) skip("live_not_forceable", `${what} is a fault only the bundled mock can inject`);
};

/** Retries what a provider throttles (rate_limited, capacity_exhausted), backing off. */
export async function throttled(fn, { tries = 6, onRetry = () => {} } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!["rate_limited", "capacity_exhausted"].includes(e.code)) throw e;
      onRetry(e.code);
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

/** Reads the mock's call log (command and options, never a secret). */
export function mockCalls(mock) {
  if (!mock) return [];
  try {
    return readFileSync(`${mock.state}/calls.log`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/**
 * Notes in the run's ledger every sandbox the test hub made so far: the ids
 * it says it made (jobs' output, its threads' sandboxes in `sandboxes.list`)
 * and, where the provider lists sandboxes by thread, each one made for a run
 * thread. Read while this hub still runs (before a restart, after a thread's
 * turn), so the sweep destroys them by id even when the hub it reads at the
 * end no longer lists them. Best effort: never throws; the ids noted.
 */
export async function noteHubSandboxes(ctx) {
  const noted = new Set();
  // One outer try: "never throws" holds by construction (it runs in category 3's outer `finally`), whatever
  // `hub.threads` or `ctx.plugin` turn out to be; what was found before a throw is still noted.
  try {
    const hub = ctx?.hub;
    if (!hub || !ctx.ledger) return [];
    // Its own guard: threads that are not iterable must not cost the independent read of what the hub made.
    let want;
    try {
      want = new Set(hub.threads ?? []);
    } catch {
      want = new Set();
    }
    try {
      const made = await hub.madeSandboxes({ provider: ctx.hubProvider?.id });
      for (const id of made?.ids ?? []) noted.add(id);
    } catch {}
    const f = ctx.plugin?.fields?.() ?? {};
    if (want.size && f.live_sandboxes && f.owning_thread) {
      try {
        const { items } = await ctx.plugin.follow(["list"], "sandboxes");
        for (const s of items) if (typeof s?.id === "string" && want.has(s.thread)) noted.add(s.id);
      } catch {}
    }
  } catch {}
  try {
    for (const id of noted) ctx.ledger.noteHubMade(id);
  } catch {}
  return [...noted];
}
