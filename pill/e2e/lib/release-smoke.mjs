// The judgements of `release-os-harness-smoke.mjs` that need no hub: its
// arguments, the model each harness runs, and whether a turn passed.

/** Every harness the hub ships that pill-router serves (`PILL_ROUTER_SHIPPED`, crates/record/src/reduce/account.rs; a test keeps the two alike). */
export const ROUTER_HARNESSES = ["claude-code", "codex", "codex-security", "antigravity", "opencode", "pi", "muse"];

export const PROMPT = "Hi. Reply with exactly HI and call no tools.";

export const USAGE = `usage: node e2e/release-os-harness-smoke.mjs --hub <pill-hub> --node <pill-node> [--pill <pill>] --router <url>
  [--harnesses ${ROUTER_HARNESSES.join(",")}]
  [--out report.json] [--label <text>] [--turn-ms 180000] [--guard strict|attributed] [--keep]
--hub, --node  the packaged programs, run where they are (their gateway and helpers are beside them)
--guard        strict: any change to a real harness home fails (default; nothing else may be running there)
               attributed: only one traced to this run, or any to a sign-in file, fails (default on macOS)
Run it as an ordinary user: Claude Code takes no full access as root.
Exits 0 when every harness passed its first turn and nothing leaked, 1 when not, 2 on a bad call.`;

const VALUES = new Set(["hub", "node", "pill", "router", "harnesses", "out", "label", "turn-ms", "guard"]);
const SWITCHES = new Set(["keep", "help"]);

/** The call's options; throws, in words for whoever made it, on one it does not know or lacks. */
export function parseArgs(argv, platform = process.platform) {
  const got = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : null;
    if (SWITCHES.has(name)) got[name] = true;
    else if (VALUES.has(name)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value`);
      got[name] = value;
    } else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (got.help) return { help: true };
  for (const name of ["hub", "node", "router"]) if (!got[name]) throw new Error(`--${name} is required`);
  const harnesses = [...new Set((got.harnesses ?? ROUTER_HARNESSES.join(",")).split(",").map((h) => h.trim()).filter(Boolean))];
  const unknown = harnesses.filter((h) => !ROUTER_HARNESSES.includes(h));
  if (unknown.length || !harnesses.length) throw new Error(`--harnesses takes ${ROUTER_HARNESSES.join(", ")}${unknown.length ? `, not ${unknown.join(", ")}` : ""}`);
  const turnMs = Number(got["turn-ms"] ?? 180_000);
  if (!Number.isInteger(turnMs) || turnMs < 1000) throw new Error("--turn-ms is a number of milliseconds, at least 1000");
  const guard = got.guard ?? (platform === "darwin" ? "attributed" : "strict");
  if (!["strict", "attributed"].includes(guard)) throw new Error("--guard is strict or attributed");
  return { hub: got.hub, node: got.node, pill: got.pill ?? null, router: got.router.replace(/\/+$/, ""), harnesses, out: got.out ?? null, label: got.label ?? null, turnMs, guard, keep: !!got.keep };
}

/** Codex Security runs Codex's models: pill-router names Codex alone for them. */
const namedAs = (harness) => (harness === "codex-security" ? "codex" : harness);

/** The wires each harness's requests go to pill-router in, as the hub has it (`PillRouterModel::speaks_with`, crates/proto/src/api.rs); the rest speak any over HTTP. */
const WIRES = { "claude-code": ["anthropic"], codex: ["openai_responses"], "codex-security": ["openai_responses"], muse: ["openai_responses"], antigravity: ["antigravity_grant"] };
const HTTP_WIRES = ["anthropic", "openai_responses", "openai_chat"];

/** Small, fast models first, by the family each harness runs best. */
const PREFERRED = {
  "claude-code": [/^claude-haiku-5/, /^claude-haiku/, /^claude-sonnet/],
  codex: [/^gpt-[\d.]+-luna$/, /^gpt-[\d.]+-terra$/, /^gpt-/],
  "codex-security": [/^gpt-[\d.]+-luna$/, /^gpt-[\d.]+-terra$/, /^gpt-/],
  antigravity: [/^gemini-[\d.]+-hydrogen$/, /^gemini-[\d.]+-hydrogen/, /^gemini-/],
  opencode: [/^glm-[\d.]+-flash$/, /^claude-haiku/, /^deepseek-.*flash$/],
  pi: [/^glm-[\d.]+-flash$/, /^claude-haiku/, /^deepseek-.*flash$/],
  muse: [/^gpt-[\d.]+-luna$/, /^glm-[\d.]+-flash$/, /^deepseek-.*flash$/],
};

/** Newer versions first within a family (`gpt-6-luna` before `gpt-5.6-luna`). */
const newestFirst = (a, b) => b.localeCompare(a, "en", { numeric: true });

/**
 * The models `harness` could run now, best first (`models`), and why there is
 * none (`why`). As the hub judges it, pill-router has to name the harness for
 * a model and serve the model in a wire the harness speaks; and it has to be
 * able to serve it now, and the hub to have synced it (`synced`, the ids of
 * its model rows; null: not looked at).
 */
export function candidateModels(harness, capabilities, synced = null) {
  const has = synced && new Set(synced);
  const speaks = WIRES[harness] ?? HTTP_WIRES;
  const named = (capabilities?.models ?? []).filter((m) => !m.image_generation && (m.recommended_harnesses ?? []).includes(namedAs(harness)));
  const spoken = named.filter((m) => (m.wires ?? []).some((w) => speaks.includes(w)));
  const now = spoken.filter((m) => m.available !== false && !m.dry && (!has || has.has(m.id)));
  const why = now.length
    ? null
    : !named.length
      ? "pill-router names no model for it"
      : !spoken.length
        ? `pill-router names ${named.length} models for it, none served over ${speaks.join(" or ")}, all it speaks`
        : `none of the ${spoken.length} models pill-router serves it is available now and synced`;
  const rank = (id) => {
    const at = PREFERRED[harness].findIndex((p) => p.test(id));
    return at < 0 ? PREFERRED[harness].length : at;
  };
  return { models: now.map((m) => m.id).sort((a, b) => rank(a) - rank(b) || newestFirst(a, b)), why };
}

/** Runs `work` over `list`, `width` at a time; the answers in order. */
export async function pooled(list, width, work) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(width, list.length)) }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await work(list[i], i);
      }
    }),
  );
  return out;
}

/** Whether a reply is the one asked for: HI alone, whatever its case, quotes or end mark. */
export const saidHi = (text) => /^["'`*]*hi["'`*]*[.!]?["'`*]*$/i.test(String(text ?? "").trim());

/** The models a thread's turns started on, as each harness said it (the transcript's `started` marks). */
export const modelsRun = (entries) => [...new Set(entries.filter((e) => e.turn?.mark === "started" && e.turn.model).map((e) => e.turn.model))];

/** Why the newest failed try of a turn failed: the hub tries again after some failures, so a turn can fail for a while without ending. */
export const lastFailure = (entries) => entries.findLast((e) => e.turn?.mark === "ended" && e.turn.error)?.turn.error ?? null;

/** OpenCode is given its model in its settings, and its driver names none as it starts. */
const NAMES_NO_MODEL = ["opencode"];
/** Antigravity takes the effort in the model's name (`gemini-4-neon` runs as `gemini-4-neon-high`). */
const EFFORT = /^-(minimal|low|medium|high|xhigh|max)$/;
const sameModel = (harness, asked, ran) => ran === asked || (harness === "antigravity" && ran.startsWith(asked) && EFFORT.test(ran.slice(asked.length)));

/**
 * Why a completed turn did not run the model asked, or null: a harness that
 * quietly took another one (`ran`, what it said it ran) has not run it.
 */
export function wrongModel(harness, asked, ran) {
  const other = ran.find((m) => !sameModel(harness, asked, m));
  if (other) return `it ran ${other}, not ${asked}`;
  return ran.length || NAMES_NO_MODEL.includes(harness) ? null : "it did not say which model it ran";
}

/** A turn's verdict from how the hub says it ended and what it replied. */
export function judgeTurn({ ended, reply, actions = [] }) {
  if (!ended) return { pass: false, why: "the turn did not end in time" };
  if (ended.how !== "completed") return { pass: false, why: `the turn ended ${ended.how ?? "with no outcome"}${ended.reason ? `: ${ended.reason}` : ""}` };
  if (!String(reply ?? "").trim()) return { pass: false, why: "the turn completed with no reply" };
  if (!saidHi(reply)) return { pass: false, why: "the reply is not HI" };
  if (actions.length) return { pass: false, why: `it called ${actions.length} tool${actions.length === 1 ? "" : "s"}` };
  return { pass: true, why: null };
}
