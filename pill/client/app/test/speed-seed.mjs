// Speeds (service tiers) for the speed picker's browser tests and pictures. The demo's catalogue lists none, so a
// stand-in pill-router answers `/v1/capabilities` (as pill-router 0.2 does, pill-router.test.mjs) with each model's
// speeds and efforts, the hub syncs them onto pill-router's own rows (`pill_router_speeds`, the path a live router's
// speeds take), and Claude Code, Codex and OpenCode are put on pill-router, so the composer's picker lists each under
// the harnesses that run its maker's models (`runsFamily`):
//   gpt-6.3-astra        Codex (and OpenCode): Standard, Fast, Ultra Fast; the 7-stop ladder (Low..Persistent)
//   claude-opus-5-5      Claude Code: offered Standard, Fast, Ultra Fast (Claude Code sends Fast at most); four efforts
//   claude-haiku-5-5     Claude Code: Standard alone; two efforts (today's dock, +0px)
//   gpt-6.3-astra-lab    Codex (and OpenCode): Standard, Fast, Ultra Fast; the 8-stop ladder (Minimal..Persistent)
// Under OpenCode no speed shows (its driver takes none): the harness gate.

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;

export const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
export const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const settle = async (ok, ms = 30_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

/** The 7-stop and 8-stop ladders (Codex's `persistent`, with `minimal` under it). */
export const SEVEN = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
export const EIGHT = ["minimal", ...SEVEN];
const THREE = ["standard", "fast", "ultrafast"];

/** The staged models, by role. */
export const M = { three: "gpt-6.3-astra", two: "claude-opus-5-5", one: "claude-haiku-5-5", eight: "gpt-6.3-astra-lab" };
/** The harness each staged model's speed control is drawn under (its row's harness name in the picker). */
export const HARNESS = { [M.three]: "Codex", [M.eight]: "Codex", [M.two]: "Claude Code", [M.one]: "Claude Code" };
const OPENAI = { wires: ["openai_responses", "openai_chat"], recommended_harnesses: ["codex", "opencode"] };
const CLAUDE = { wires: ["anthropic"], recommended_harnesses: ["claude-code"] };
const MODELS = [
  { id: M.three, speeds: THREE, efforts: SEVEN, ...OPENAI },
  { id: M.two, speeds: THREE, efforts: ["low", "medium", "high", "xhigh"], ...CLAUDE },
  { id: M.one, speeds: ["standard"], efforts: ["low", "high"], ...CLAUDE },
  { id: M.eight, speeds: THREE, efforts: EIGHT, ...OPENAI },
];

/**
 * A stand-in pill-router on a free port: `/v1/capabilities` with the models above (and `extra`, more of the same
 * shape: a longer list), any other path 404. `setSpeeds`
 * changes what it says of one model's speeds from then on (pull it with `pill_router.sync`).
 */
export function startRouter(extra = []) {
  const models = [...MODELS, ...extra];
  const speeds = new Map(models.map((m) => [m.id, m.speeds]));
  const caps = () => ({
    service: "pill-router",
    version: "0.2.0",
    auth: { data_plane_protected: false },
    grant_brokers: { antigravity: { available: false } },
    models: models.map((m) => ({ id: m.id, wires: m.wires, recommended_harnesses: m.recommended_harnesses, ...(speeds.get(m.id).length ? { speeds: speeds.get(m.id) } : {}), default_speed: "standard", efforts: m.efforts })),
  });
  return new Promise((done) => {
    const server = createServer((req, res) => {
      res.writeHead(req.url === "/v1/capabilities" ? 200 : 404, { "content-type": "application/json" });
      res.end(req.url === "/v1/capabilities" ? J(caps()) : "{}");
    });
    server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close(), setSpeeds: (id, list) => speeds.set(id, list) }));
  });
}

/** One model's speeds changed at the stand-in router, synced, and waited for on its row. */
export async function routeSpeeds(hub, router, id, list) {
  router.setSpeeds(id, list);
  const answer = cmd(hub, "pill_router.sync", {});
  if (!(await settle(() => J(rows(hub, "model").find((x) => x.name === id)?.speeds ?? []) === J(list)))) throw new Error(`${id} never took ${J(list)}: ${J(answer)} ${J(rows(hub, "model").find((x) => x.name === id))}`);
}

/**
 * Connects the stand-in router (`extra`: more models, `startRouter`), waits until every model's row carries its speeds and efforts, and puts Claude Code,
 * Codex and OpenCode on pill-router. Gives back the router (close it when done) and the models by role (`M`). Throws, saying what the hub
 * holds, when it does not settle.
 */
export async function stageModels(hub, extra = []) {
  const router = await startRouter(extra);
  // Closed on any throw, a hub call's own too: left listening, it holds the caller's process open.
  try {
    const answers = [cmd(hub, "pill_router.connect", { url: router.url })];
    const synced = () => {
      const rs = rows(hub, "model");
      return [...MODELS, ...extra].every((m) => {
        const r = rs.find((x) => x.name === m.id);
        return r && J(r.speeds ?? []) === J(m.speeds) && J(r.efforts ?? []) === J(m.efforts);
      });
    };
    if (!(await settle(synced))) {
      answers.push(cmd(hub, "pill_router.sync", {}));
      if (!(await settle(synced))) {
        throw new Error(`pill-router's speeds never landed: ${J(rows(hub, "model").filter((x) => MODELS.some((m) => m.id === x.name)))} after ${J(answers).slice(0, 600)}; ${J(rows(hub, "workspace")[0]?.pill_router ?? null).slice(0, 600)}`);
      }
    }
    answers.push(cmd(hub, "harness.add", { name: "opencode", version: "1" }));
    const ON = ["claude-code", "codex", "opencode"];
    for (const harness of ON) answers.push(cmd(hub, "harness.set_auth", { harness, mode: "pill_router" }));
    const on = () => ON.every((h) => rows(hub, "workspace")[0]?.routing?.harnesses?.[h]?.mode === "pill_router");
    if (!(await settle(on))) {
      throw new Error(`Claude Code, Codex and OpenCode never went on pill-router: ${J(answers).slice(0, 600)}`);
    }
    return { router, ...M };
  } catch (e) {
    router.close();
    throw e;
  }
}
