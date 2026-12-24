// The command line of `pill-e2e`, parsed into a plain plan: which lanes run,
// in which mode, with which filters. Pure: no I/O, so the tests can drive it.

export const HARNESSES = ["claude-code", "codex", "opencode", "antigravity", "muse", "pi"];
export const TIERS = ["S", "M", "L"];
export const LANES = [1, 2, 3, 4, 5, 6, 7, 8];

/** Which lanes each mode runs (Lane 7 joins any mode when --upgrade-from is given). */
export const MODE_LANES = {
  fast: [1, 3, 4, 5, 8],
  live: [1, 2, 3, 4, 5, 6, 8],
  lanes: [],
};

export const USAGE = `pill-e2e: the pill.dev end-to-end verification matrix

  pill-e2e --fast                     PR / slice gate: Lane 1, Lane 3 (mock), Lane 4 Tier S, Lane 5 layout-lint, Lane 8 install
  pill-e2e --live                     pre-release: Lanes 1-6 with live accounts, Tier M/L, screenshots, Run Cloud; Lane 8
  pill-e2e --lane 1,5                 only these lanes (1-8)
  pill-e2e --self-test                orchestration, report schema, isolation guard and stubs; no hub, no accounts
  pill-e2e --dry-run [--fast|--live]  plan only: every lane says what it would do; nothing is started

Filters and slots:
  --harness <id|all>[,<id>]   Lane 2 harnesses: ${HARNESSES.join(", ")}
  --tier <S|M|L|none>[,...]   Lane 4 scale.ts tiers (fast: S, live: M,L); --scale is the same
  --ui-tier <S|M|L>           Lane 4's UI scale driver on this tier's thread count (turns it on)
  --ui-only                   Lane 4's UI scale driver alone, no scale.ts tier (implies --lane 4)
  --upgrade-from <bin-dir>    Lane 7: the previous release's pill-hub/pill-node (dormant without it);
                              alone, it runs Lane 7 only
  --out <dir>                 where report.json, report.html and artifacts go (default: a fresh temp dir)
  --bin-dir <dir>             the pill-hub / pill-node under test (default: pill/target/release)
  --isolation <strict|attributed>  real-home guard (default: strict on offbox/CI, attributed on a shared Mac)
  --strict                    an unexpected skip (lane, check or harness cell) fails the run;
                              expected ones (Lane 7 dormant, slices not landed, live-only in --fast) do not
  --keep                      keep the sandbox (hub and node folders) after the run
  --json                      print report.json to stdout at the end
  -h, --help`;

export class ArgError extends Error {}

function splitList(v) {
  return String(v)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * @param {string[]} argv the arguments after the program
 * @param {Record<string,string|undefined>} env for defaults that depend on where it runs
 */
export function parseArgs(argv, env = {}) {
  const o = {
    mode: null,
    lanes: null,
    harnesses: null,
    tiers: null,
    uiTier: null,
    uiOnly: false,
    upgradeFrom: null,
    dryRun: false,
    selfTest: false,
    out: null,
    binDir: null,
    isolation: null,
    strict: false,
    keep: false,
    json: false,
    help: false,
  };
  const need = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new ArgError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    if (a.startsWith("--") && a.includes("=")) {
      inline = a.slice(a.indexOf("=") + 1);
      a = a.slice(0, a.indexOf("="));
    }
    const val = () => (inline !== null ? inline : need(i++, a));
    switch (a) {
      case "--fast":
      case "--live":
        if (o.mode && o.mode !== a.slice(2)) throw new ArgError("--fast and --live are two modes; give one");
        o.mode = a.slice(2);
        break;
      case "--lane":
      case "--lanes": {
        const ls = splitList(val()).map((x) => Number(x));
        for (const l of ls) if (!LANES.includes(l)) throw new ArgError(`--lane takes 1-8, not ${l}`);
        o.lanes = [...new Set([...(o.lanes ?? []), ...ls])].sort((x, y) => x - y);
        break;
      }
      case "--harness": {
        const hs = splitList(val());
        if (hs.includes("all")) o.harnesses = [...HARNESSES];
        else {
          for (const h of hs) if (!HARNESSES.includes(h)) throw new ArgError(`--harness: unknown harness ${h} (${HARNESSES.join(", ")}, all)`);
          o.harnesses = hs;
        }
        break;
      }
      case "--all":
        o.harnesses = [...HARNESSES];
        break;
      case "--tier":
      case "--scale": {
        const ts = splitList(val()).map((t) => t.toUpperCase());
        if (ts.length === 1 && ts[0] === "NONE") {
          o.tiers = [];
          break;
        }
        for (const t of ts) if (!TIERS.includes(t)) throw new ArgError(`${a} takes S, M, L or none, not ${t}`);
        o.tiers = ts;
        break;
      }
      case "--ui-tier": {
        const t = val().toUpperCase();
        if (!TIERS.includes(t)) throw new ArgError(`--ui-tier takes S, M or L, not ${t}`);
        o.uiTier = t;
        break;
      }
      case "--ui-only":
        o.uiOnly = true;
        break;
      case "--upgrade-from":
        o.upgradeFrom = val();
        break;
      case "--dry-run":
        o.dryRun = true;
        break;
      case "--self-test":
        o.selfTest = true;
        break;
      case "--out":
        o.out = val();
        break;
      case "--bin-dir":
        o.binDir = val();
        break;
      case "--isolation": {
        const v = val();
        if (!["strict", "attributed"].includes(v)) throw new ArgError("--isolation takes strict or attributed");
        o.isolation = v;
        break;
      }
      case "--strict":
        o.strict = true;
        break;
      case "--keep":
        o.keep = true;
        break;
      case "--json":
        o.json = true;
        break;
      case "-h":
      case "--help":
        o.help = true;
        break;
      default:
        throw new ArgError(`unknown argument ${argv[i]}`);
    }
  }
  return resolvePlan(o, env);
}

/** From what was given to what runs. */
export function resolvePlan(o, env = {}) {
  const plan = { ...o };
  if (plan.help) return plan;
  if (plan.selfTest) {
    plan.mode = "self-test";
    plan.dryRun = true;
    plan.lanes = plan.lanes ?? [...LANES];
  } else if (plan.lanes && !plan.mode) {
    plan.mode = "lanes";
  } else if (!plan.mode && plan.uiOnly) {
    plan.mode = "lanes";
    plan.lanes = [4];
  } else if (!plan.mode && plan.upgradeFrom) {
    plan.mode = "lanes";
    plan.lanes = [7];
  } else if (!plan.mode) {
    throw new ArgError("say what to run: --fast, --live, --lane <n>, --self-test or --dry-run with one of them");
  }
  const live = plan.mode === "live";
  if (!plan.lanes) plan.lanes = [...MODE_LANES[plan.mode]];
  // Lane 7 is a slot: it joins whatever runs when a previous release is given,
  // and stays in the plan (reported dormant) when Lane 7 was asked for alone.
  if (plan.upgradeFrom && !plan.lanes.includes(7)) plan.lanes = [...plan.lanes, 7];
  if (!plan.upgradeFrom && (plan.mode === "fast" || plan.mode === "live") && !plan.lanes.includes(7)) plan.lanes = [...plan.lanes, 7];
  plan.lanes.sort((a, b) => a - b);
  plan.live = live;
  plan.harnesses = plan.harnesses ?? [...HARNESSES];
  if (plan.uiOnly) {
    if (!plan.lanes.includes(4)) plan.lanes = [...plan.lanes, 4].sort((a, b) => a - b);
    plan.tiers = [];
    plan.uiTier = plan.uiTier ?? "S";
  }
  plan.tiers = plan.tiers ?? (live ? ["M", "L"] : ["S"]);
  // A shared Mac has other agents writing their own homes all the time; there only
  // writes that trace back to this run count. Offbox and CI have nothing else running.
  plan.isolation = plan.isolation ?? (env.CI || env.OFFBOX_RUN_ID || env.OFFBOX || env.PILL_E2E_ISOLATION === "strict" ? "strict" : "attributed");
  return plan;
}
