// The suite's command line. A secret never goes on it: the credential is
// named by --credential-env (the NAME of an environment variable), and a
// flag that looks like it carries a secret is refused without echoing it.

import { CATEGORIES } from "./scorecard.mjs";
import { ENV_NAME } from "./secrets.mjs";

export const USAGE = `\
test-sandbox-plugin-live.sh [options]

  Mock self-test (default, $0): the bundled mock v1.2 plugin, every category.
    test-sandbox-plugin-live.sh --self-test

  Live, against a funded test account (spends money):
    E2B_TEST_KEY=... test-sandbox-plugin-live.sh --live \\
      --plugin ./target/release/pill-sandbox-e2b --provider-id e2b.dev --credential-env E2B_TEST_KEY

Options:
  --plugin <path>           the pill-sandbox-<name> program under test (default: the bundled mock)
  --provider-id <id>        the provider's id, for the report (e.g. e2b.dev)
  --credential-env <NAME>   the environment variable holding its key (never the key itself)
  --live                    run against the real provider (needs --plugin and --credential-env)
  --self-test               the bundled mock, every category, fault-injection on ($0)
  --scenarios <list|all>    categories by number or key: ${CATEGORIES.map((c) => `${c.id}=${c.key}`).join(", ")}
  --burst <n>               sandboxes at once in the chaos burst (default 5, at most 20)
  --image <base>            the base for created sandboxes (default "default")
  --public                  also check an opt-in --public preview endpoint (off by default)
  --cat3-harness <mode>     category 3's hub thread (steer, Pill MCP, branch_push): scripted (a scripted ACP
                            agent in the mock's base, no model, $0; the default with the bundled mock), live
                            (a real harness, --cat3-live-harness; spends model tokens) or off (the default
                            with --plugin)
  --cat3-live-harness <h>   with --cat3-harness live: the harness the thread runs on (e.g. claude-code);
                            its harness.add settings (how it reaches its model through Pill) as JSON in
                            $PILL_E2E_CAT3_LIVE_SETTINGS, never on the command line (each value redacted)
  --bin-dir <dir>           pill-hub / pill-node build for the hub-level checks (default pill/target/release)
  --hub <auto|off|required> the isolated test hub: auto (when built), off, or required (fail without it)
  --keep-for-ui             category 8: keep the test hub up for a UI walkthrough (until SIGINT or --ui-wait-s)
  --ui-wait-s <s>           with --keep-for-ui, how long to keep it up (default 900)
  --ui-smoke <cmd>          category 8: a command run with PILL_SUITE_HUB_URL and PILL_SUITE_PAIR_FILE set
  --data-dir <dir>          parent of the run's folder (must be under the temp folder)
  --out <dir>               where scorecard.json / scorecard.md go (default: the run's folder)
  --deadline-s <s>          stop the categories and sweep at this many seconds (live default 3000): keep a
                            boat.dev job_start timeout_s >= build_s + deadline_s + 900, and never job_stop a live run
  --sweep-only              with --run-id <id>, --plugin and --credential-env: only sweep (destroy) what a
                            killed run left at the provider, by its pill-e2e-<id> prefix
  --strict                  an unexpected skip fails the run
  --keep                    keep the run's folder afterwards (secrets scrubbed)
  --json                    print the scorecard JSON on stdout
  --dry-run                 say what would run; start nothing
  --help

Exit: 0 pass, 1 fail (a failed check, an orphan left, a leak), 2 bad arguments, 130/143 aborted.`;

/** Category 3's hub-thread harness: the scripted ACP agent ($0, default), a real one (opt-in, spends), or none. */
export const CAT3_HARNESS_MODES = ["scripted", "live", "off"];

const SECRETISH = /^--(credential|token|key|secret|api-key|apikey|password)(=|$)/i;

export function parseArgs(argv, env = process.env) {
  const o = {
    plugin: null,
    providerId: null,
    credentialEnv: null,
    live: false,
    selfTest: false,
    scenarios: CATEGORIES.map((c) => c.id),
    burst: 5,
    image: "default",
    public: false,
    binDir: env.PILL_E2E_BIN_DIR ?? null,
    hub: "auto",
    keepForUi: false,
    uiWaitS: 900,
    uiSmoke: null,
    dataDir: null,
    out: null,
    strict: false,
    keep: false,
    json: false,
    dryRun: false,
    help: false,
    runId: null,
    faults: null,
    deadlineS: null,
    sweepOnly: false,
    cat3Harness: null,
    cat3LiveHarness: null,
  };
  const need = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (SECRETISH.test(a)) throw new Error(`${a.split("=")[0]} is refused: a secret never goes on the command line; put it in an environment variable and pass --credential-env <NAME>`);
    switch (a) {
      case "--plugin":
        o.plugin = need(i++, a);
        break;
      case "--provider-id":
        o.providerId = need(i++, a);
        break;
      case "--credential-env":
        o.credentialEnv = need(i++, a);
        if (!ENV_NAME.test(o.credentialEnv)) throw new Error("--credential-env takes the NAME of an environment variable (letters, digits, _), never the secret itself");
        break;
      case "--live":
        o.live = true;
        break;
      case "--self-test":
        o.selfTest = true;
        break;
      case "--scenarios":
        o.scenarios = parseScenarios(need(i++, a));
        break;
      case "--burst": {
        const n = Number(need(i++, a));
        if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("--burst is 1 to 20");
        o.burst = n;
        break;
      }
      case "--cat3-harness": {
        const v = need(i++, a);
        if (!CAT3_HARNESS_MODES.includes(v)) throw new Error(`--cat3-harness is ${CAT3_HARNESS_MODES.join(", ")}`);
        o.cat3Harness = v;
        break;
      }
      case "--cat3-live-harness":
        o.cat3LiveHarness = need(i++, a);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(o.cat3LiveHarness)) throw new Error("--cat3-live-harness is a harness name (letters, digits, . _ -)");
        break;
      case "--image":
        o.image = need(i++, a);
        break;
      case "--public":
        o.public = true;
        break;
      case "--bin-dir":
        o.binDir = need(i++, a);
        break;
      case "--hub": {
        const v = need(i++, a);
        if (!["auto", "off", "required"].includes(v)) throw new Error("--hub is auto, off or required");
        o.hub = v;
        break;
      }
      case "--keep-for-ui":
        o.keepForUi = true;
        break;
      case "--ui-wait-s": {
        const n = Number(need(i++, a));
        if (!Number.isFinite(n) || n < 0) throw new Error("--ui-wait-s is seconds");
        o.uiWaitS = n;
        break;
      }
      case "--ui-smoke":
        o.uiSmoke = need(i++, a);
        break;
      case "--data-dir":
        o.dataDir = need(i++, a);
        break;
      case "--out":
        o.out = need(i++, a);
        break;
      case "--deadline-s": {
        const n = Number(need(i++, a));
        if (!Number.isInteger(n) || n < 1) throw new Error("--deadline-s is whole seconds");
        o.deadlineS = n;
        break;
      }
      case "--sweep-only":
        o.sweepOnly = true;
        break;
      case "--strict":
        o.strict = true;
        break;
      case "--keep":
        o.keep = true;
        break;
      case "--json":
        o.json = true;
        break;
      case "--dry-run":
        o.dryRun = true;
        break;
      case "--help":
      case "-h":
        o.help = true;
        break;
      // A fixed run id (--sweep-only names the run to clean up; tests pin it), and mock faults as JSON.
      case "--run-id":
        o.runId = need(i++, a);
        if (!/^[a-z0-9]{4,16}$/.test(o.runId)) throw new Error("--run-id is 4 to 16 lowercase letters or digits");
        break;
      case "--mock-faults":
        try {
          o.faults = JSON.parse(need(i++, a));
        } catch {
          throw new Error("--mock-faults is a JSON object");
        }
        break;
      default:
        throw new Error(`unknown option ${a.startsWith("--") ? a.split("=")[0] : "(a bare word)"}; see --help`);
    }
  }
  if (o.live && o.selfTest) throw new Error("--live and --self-test are two different runs; pick one");
  if (o.sweepOnly) {
    if (!o.runId || !o.plugin || !o.credentialEnv) throw new Error("--sweep-only needs --run-id <id>, --plugin and --credential-env: it destroys what a killed run left, by its pill-e2e-<id> prefix");
    if (o.selfTest || o.live) throw new Error("--sweep-only runs nothing but the sweep; drop --self-test / --live");
  }
  if (o.cat3Harness === "live" && !o.cat3LiveHarness) throw new Error("--cat3-harness live needs --cat3-live-harness <name>: the harness the hub thread runs on (it spends that harness's model tokens)");
  if (o.cat3LiveHarness && o.cat3Harness !== "live") throw new Error("--cat3-live-harness goes with --cat3-harness live");
  // Unasked: the scripted agent with the bundled mock (no model, no spend), nothing with a provider's own plugin.
  o.cat3Harness ??= o.plugin ? "off" : "scripted";
  if (o.selfTest && o.plugin) throw new Error("--self-test runs the bundled mock; to test a plugin, drop --self-test (static) or add --live");
  if (o.live && !o.plugin) throw new Error("--live needs --plugin <path to pill-sandbox-NAME>");
  if (o.live && !o.credentialEnv) throw new Error("--live needs --credential-env <NAME>: the key is read from that variable");
  if (o.live && o.faults) throw new Error("--mock-faults is for the mock alone");
  if (!o.live && o.plugin && !o.selfTest && !o.sweepOnly) {
    // A plugin without --live: its static conformance only (no create, no spend).
    o.staticOnly = true;
  }
  return o;
}

export function parseScenarios(text) {
  if (text === "all") return CATEGORIES.map((c) => c.id);
  const out = new Set();
  for (const raw of text.split(",").map((s) => s.trim()).filter(Boolean)) {
    const c = CATEGORIES.find((x) => String(x.id) === raw || x.key === raw);
    if (!c) throw new Error(`unknown scenario ${raw}: ${CATEGORIES.map((x) => `${x.id}/${x.key}`).join(", ")}`);
    out.add(c.id);
  }
  if (!out.size) throw new Error("--scenarios names none");
  return [...out].sort((a, b) => a - b);
}
