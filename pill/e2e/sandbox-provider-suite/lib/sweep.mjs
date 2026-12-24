// The run's ledger of what it made at a provider, and the mandatory orphan
// sweep that always runs in the runner's `finally` (failure, throw, SIGINT
// or SIGTERM alike), once in-flight creates have settled and the test hub
// has been drained and stopped:
//
//   1. every sandbox the ledger noted, every `list` item tagged with the
//      run's `pill-e2e-<run-id>` prefix (its thread or name) or made by the
//      test hub for one of the run's threads, every sandbox id the hub said
//      it made (read before the hub stopped), every id the ledger saw the
//      test hub make during the run (kept across a hub restart, which a
//      restarted hub's own list may no longer show), and — only when this run ran
//      `pill-hub plugin test --live` and a baseline `list` was taken before
//      it — the `pill-conformance` sandboxes that run made (by the ids it
//      printed, else new since the baseline);
//   2. every warm base named with the prefix, or noted by the ledger (a
//      save that timed out is looked for until it shows, for a while);
//   3. each destroyed / deleted (tried three times, backing off); a destroy
//      answered `not_found` (the hub reaped it, or a category's own destroy
//      landed) counts as gone, and is reported apart as `alreadyGone`;
//   4. listed again: 0 test sandboxes and 0 test warm bases must remain, and
//      each ledger id must answer `not_found` or `destroyed` to `status`.
//
// `ok` is true only when that is proven: anything left, a list that could
// not be read, a create that never told its id, or a timed-out warm save
// that never showed makes it false (`unverified` says why), loudly.
// A static run (`verifyOnly`) destroys nothing: it only looks.

import { sleep } from "../../lib/proc.mjs";

export function createLedger() {
  const created = new Map();
  const destroyed = new Set();
  const warm = new Map(); // name -> { uncertain }
  const unaccounted = [];
  // Sandboxes the test hub made for the run's threads and jobs, as seen while it ran (category 3's thread
  // sandboxes; every one the hub listed before category 7 restarted it): the sweep's even when the hub
  // it reads at the end (a restarted one) no longer lists them.
  const hubMade = new Set();
  return {
    onCreate(id, args = []) {
      created.set(id, { at: Date.now(), thread: args[args.indexOf("--thread") + 1] ?? null });
    },
    onDestroy(id) {
      if (id) destroyed.add(id);
    },
    /** A sandbox the test hub made for the run (never one the suite made itself: those are `onCreate`'s). */
    noteHubMade(id) {
      if (typeof id === "string" && id) hubMade.add(id);
    },
    hubMade() {
      return [...hubMade];
    },
    /** A create that may have made a sandbox but never told its id (timed out, killed, no answer). */
    onUnaccounted(args = [], why = "") {
      const i = args.indexOf("--thread");
      unaccounted.push({ thread: i >= 0 ? args[i + 1] : null, why });
    },
    noteWarm(name, { uncertain = false } = {}) {
      if (!name) return;
      const was = warm.get(name);
      warm.set(name, { uncertain: uncertain || !!was?.uncertain });
    },
    forgetWarm(name) {
      warm.delete(name);
    },
    live() {
      return [...created.keys()].filter((id) => !destroyed.has(id));
    },
    all() {
      return [...created.keys()];
    },
    warmNames() {
      return [...warm.keys()];
    },
    warmUncertain(name) {
      return !!warm.get(name)?.uncertain;
    },
    unaccounted() {
      return [...unaccounted];
    },
    get counts() {
      return { created: created.size, destroyed: destroyed.size, warm: warm.size, unaccounted: unaccounted.length, hubMade: hubMade.size };
    },
  };
}

/** The `list` items of a plugin, all pages, or null when it does not declare live_sandboxes. Throws when the list fails. */
async function listAll(plugin) {
  if (!plugin.fields().live_sandboxes) return null;
  return (await plugin.follow(["list"], "sandboxes")).items;
}

async function warmAll(plugin) {
  if (!plugin.fields().warm_bases) return null;
  return (await plugin.follow(["warm", "list"], "bases")).items;
}

/**
 * What a `list` looked like before the run made anything: the ids, or
 * `null` when it could not be read (or the plugin lists nothing): with no
 * baseline, nothing the run did not tag is ever taken for the run's.
 */
export async function baselineOf(plugin) {
  try {
    const items = await listAll(plugin);
    return items === null ? null : new Set(items.map((s) => s.id));
  } catch {
    return null;
  }
}

/**
 * Whether a name is the run's: the prefix itself, or the prefix and a `-`
 * after it. Never a bare `startsWith`: a short run id (`abcd`) must not
 * match another run's (`abcd1234`) sandboxes.
 */
export const ownedBy = (prefix) => (v) => typeof v === "string" && (v === prefix || v.startsWith(`${prefix}-`));
const tagged = (prefix) => {
  const owned = ownedBy(prefix);
  return (s) => [s?.thread, s?.name].some(owned);
};

async function retry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(1000 * (i + 1));
    }
  }
  throw last;
}

/**
 * @param {{
 *   plugin: any, prefix: string, ledger: ReturnType<typeof createLedger>,
 *   baseline?: Set<string>|null, threads?: string[], hubSandboxes?: string[],
 *   conformance?: { ran: boolean, ids: string[] }, verifyOnly?: boolean,
 *   warmWaitMs?: number, log?: (s:string)=>void
 * }} o
 */
export async function sweep({ plugin, prefix, ledger, baseline = null, threads = [], hubSandboxes = [], conformance = { ran: false, ids: [] }, verifyOnly = false, byPrefixOnly = false, warmWaitMs = 60_000, log = () => {} }) {
  const out = {
    plugin: plugin.label,
    prefix,
    verifyOnly,
    sandboxes: { found: [], destroyed: [], alreadyGone: [], failed: [], remaining: [] },
    warm: { found: [], deleted: [], failed: [], remaining: [] },
    unverified: [],
    notes: [],
    errors: [],
    ok: false,
  };
  const hubThreads = new Set(threads);
  const byPrefix = tagged(prefix);
  const ownedName = ownedBy(prefix);
  const isOurs = (s) => byPrefix(s) || (typeof s?.thread === "string" && hubThreads.has(s.thread));
  // `pill-conformance` sandboxes are the run's only when it ran `plugin test --live`, and then only
  // the ids it printed, or ones new since a baseline taken before it.
  const conformanceIds = new Set(conformance.ran ? conformance.ids : []);
  // The ids it printed, and only those; new-since-baseline only when it printed none (its create failed or
  // timed out before it could say), so another run's `plugin test --live` on the same account is never touched.
  const isConformance = (s) =>
    conformance.ran && s?.thread === "pill-conformance" && (conformanceIds.size ? conformanceIds.has(s.id) : baseline !== null && !baseline.has(s.id));
  // The hub-made ids the ledger saw too: a thread's sandbox from before a hub restart is destroyed by its id,
  // not only found in the final list.
  const want = new Set([...ledger.live(), ...hubSandboxes, ...ledger.hubMade(), ...conformanceIds]);
  const lists = plugin.fields().live_sandboxes;
  let listed = false;
  try {
    const items = await listAll(plugin);
    listed = items !== null;
    for (const s of items ?? []) if (s?.id && (isOurs(s) || ledger.all().includes(s.id) || isConformance(s))) want.add(s.id);
  } catch (e) {
    out.errors.push(`list: ${e.message}`);
    out.unverified.push("the provider's list could not be read: sandboxes the run did not note by id cannot be ruled out");
  }
  if (byPrefixOnly && !(lists && plugin.fields().owning_thread)) out.unverified.push("the provider cannot list its sandboxes by thread: a run's sandboxes cannot be found by its prefix alone");
  if (byPrefixOnly) {
    // RN-B: the test hub names a thread's sandbox by the hub's own thread id (`thr_…`), never the prefix,
    // and a killed run's hub (and its list of threads) is gone. Only the run's own `pill-e2e-<id>-…` tags match.
    const note = `--sweep-only matches only sandboxes tagged ${prefix} or ${prefix}-…: ones the killed run's test hub made for its threads carry the hub's thread id (thr_…), not the prefix, and cannot be found by prefix alone (check the provider's console for those)`;
    out.notes.push(note);
    log(`sweep: NOTE ${note}`);
  }
  if (conformance.ran && !conformanceIds.size && baseline === null) out.unverified.push("`pill-hub plugin test --live` ran with no baseline list and printed no sandbox id: its `pill-conformance` sandbox, if any is left, is not the suite's to destroy");
  for (const u of ledger.unaccounted()) {
    const findable = listed && plugin.fields().owning_thread && u.thread;
    if (!findable) out.unverified.push(`a create for ${u.thread ?? "an untagged sandbox"} ${u.why} and the provider's list cannot say what it made`);
  }
  out.sandboxes.found = [...want];
  if (!verifyOnly) {
    for (const id of want) {
      try {
        let attempt = 0;
        const already = await retry(async () => {
          attempt++;
          const r = await plugin.call(["destroy", "--", id], { timeoutMs: 120_000 });
          // Already gone (the hub reaped it after a restart, or a category's own destroy landed): nothing to do,
          // and nothing leaked: reported apart from what the sweep itself destroyed. Only on the first attempt:
          // a not_found on a retry most likely means an earlier attempt's destroy landed before it errored or
          // timed out (Sprites reports a sprite being deleted as not_found), so the sweep destroyed it.
          if (plugin.errorCode(r) === "not_found") return attempt === 1;
          if (r.code !== 0 || r.json?.state !== "destroyed") throw new Error(`destroy ${id}: ${r.json?.error?.code ?? `exit ${r.code}`}`);
          return false;
        });
        if (already) {
          out.sandboxes.alreadyGone.push(id);
          log(`sweep: ${id} already gone`);
        } else {
          out.sandboxes.destroyed.push(id);
          log(`sweep: destroyed ${id}`);
        }
      } catch (e) {
        out.sandboxes.failed.push(id);
        out.errors.push(e.message);
      }
    }
  }
  // Warm bases: the ledger's, and any named with the prefix. A save that timed out may still land: looked for a while.
  const bases = new Set(ledger.warmNames());
  const readWarm = async () => (await warmAll(plugin)) ?? [];
  try {
    for (const b of await readWarm()) if (ownedName(b?.name)) bases.add(b.name);
  } catch (e) {
    out.errors.push(`warm list: ${e.message}`);
    if (plugin.fields().warm_bases) out.unverified.push("the provider's warm list could not be read");
  }
  out.warm.found = [...bases];
  if (!verifyOnly) {
    for (const name of bases) {
      try {
        let gone = false;
        const end = Date.now() + (ledger.warmUncertain(name) ? warmWaitMs : 0);
        do {
          const r = await plugin.call(["warm", "delete", "--name", name], { timeoutMs: 120_000 });
          if (r.code === 0) {
            gone = true;
            break;
          }
          if (plugin.errorCode(r) !== "not_found") throw new Error(`warm delete ${name}: ${r.json?.error?.code ?? `exit ${r.code}`}`);
          // not_found: gone, unless its save timed out and it may still show.
          if (!ledger.warmUncertain(name)) {
            gone = true;
            break;
          }
          await sleep(5_000);
        } while (Date.now() < end);
        if (!gone) out.unverified.push(`warm base ${name}: its save timed out and it never showed in ${Math.round(warmWaitMs / 1000)} s; it may still land and bill`);
        out.warm.deleted.push(name);
        ledger.forgetWarm(name);
      } catch (e) {
        out.warm.failed.push(name);
        out.errors.push(e.message);
      }
    }
  }
  // Verify: listed again, and each id the run made asked after directly.
  const remaining = new Set();
  try {
    const items = await listAll(plugin);
    for (const s of items ?? []) if (s?.id && (isOurs(s) || ledger.all().includes(s.id) || want.has(s.id) || isConformance(s))) remaining.add(s.id);
  } catch (e) {
    out.errors.push(`list (verify): ${e.message}`);
    if (lists) out.unverified.push("the provider's list could not be read again to verify");
    for (const id of want) remaining.add(id);
  }
  for (const id of new Set([...ledger.all(), ...want])) {
    if (remaining.has(id)) continue;
    const r = await plugin.call(["status", "--", id], { timeoutMs: 60_000 });
    const gone = plugin.errorCode(r) === "not_found" || r.json?.state === "destroyed";
    if (!gone) remaining.add(id);
  }
  out.sandboxes.remaining = [...remaining];
  try {
    const left = await readWarm();
    out.warm.remaining = left.filter((b) => typeof b?.name === "string" && (ownedName(b.name) || bases.has(b.name))).map((b) => b.name);
  } catch (e) {
    out.errors.push(`warm list (verify): ${e.message}`);
    if (plugin.fields().warm_bases) out.unverified.push("the provider's warm list could not be read again to verify");
    out.warm.remaining = [...bases];
  }
  // A static run sent nothing that makes anything (refused at the call): what it cannot list it cannot have made.
  if (verifyOnly && ledger.all().length === 0 && ledger.unaccounted().length === 0) out.unverified = [];
  out.unverified = [...new Set(out.unverified)];
  out.ok = out.sandboxes.remaining.length === 0 && out.warm.remaining.length === 0 && out.unverified.length === 0;
  return out;
}
