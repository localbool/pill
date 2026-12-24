// Category 8: the UI setup and lifecycle hook for computer-use QA of
// Settings → Places → Cloud sandboxes (Desktop / Tablet / Phone, Dark & Light).
// The suite does not drive a browser itself; it hands one the test hub:
//   - ui-hook.json in the output folder: the loopback hub address, the
//     provider as the hub lists it, and the path of a 0600 file holding a
//     one-time device pairing (the token is never printed or reported);
//   - --ui-smoke <cmd>: run with PILL_SUITE_HUB_URL and PILL_SUITE_PAIR_FILE
//     (e.g. an agent-browser / Playwright smoke), its exit code the check's;
//   - --keep-for-ui: the hub stays up (until SIGINT or --ui-wait-s) for an
//     interactive walkthrough; the orphan sweep runs when it ends.

import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand, sleep } from "../../lib/proc.mjs";
import { skip } from "../lib/scorecard.mjs";
import { needHub } from "./common.mjs";

export const id = 8;

export async function run(ctx, cat) {
  let hook = null;
  await cat.check("provider-listed-for-settings", async () => {
    needHub(ctx, { creates: false });
    const places = await ctx.hub.read("places.list", {});
    const text = JSON.stringify(places);
    if (!places?.ok) throw new Error(`places.list: ${text.slice(0, 300)}`);
    if (!text.includes(ctx.hubProvider.id)) throw new Error("places.list does not show the provider Settings → Places → Cloud sandboxes lists");
    const row = await ctx.hub.provider(ctx.hubProvider.name);
    return `places.list shows ${row?.name ?? ctx.hubProvider.id} (fields ${Object.entries(row?.fields ?? {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "none"}; capabilities ${JSON.stringify(row?.capabilities ?? {})})`;
  });

  await cat.check("ui-hook-handoff", async () => {
    needHub(ctx, { creates: false });
    const pairFile = join(ctx.run.dir("ui"), "pairing.json");
    const d = await ctx.hub.pairDevice(join(ctx.run.root, "ui"));
    writeFileSync(pairFile, JSON.stringify({ device: d.device, token: d.token }), { mode: 0o600 });
    chmodSync(pairFile, 0o600);
    const url = `http://${ctx.hub.clientsAddr}`;
    hook = { hubUrl: url, clientsAddr: ctx.hub.clientsAddr, pairFile, provider: { id: ctx.hubProvider.id, name: ctx.hubProvider.name }, viewports: ["1440x900", "834x1194 coarse", "390x844 coarse"], themes: ["dark", "light"], route: "Settings → Places → Cloud sandboxes" };
    const out = join(ctx.outDir, "ui-hook.json");
    writeFileSync(out, `${JSON.stringify(hook, null, 2)}\n`);
    return `ui-hook.json written (hub ${url}, a one-time pairing in a 0600 file, never printed)`;
  });

  await cat.check("ui-smoke", async () => {
    if (!ctx.opts.uiSmoke) skip("opt_in", "no --ui-smoke command given (computer-use runs the walkthrough from ui-hook.json)");
    if (!hook) skip("needs_ui_hook", "no hook");
    const r = await runCommand("sh", ["-c", ctx.opts.uiSmoke], { env: ctx.run.env({ PILL_SUITE_HUB_URL: hook.hubUrl, PILL_SUITE_PAIR_FILE: hook.pairFile, PILL_SUITE_UI_HOOK: join(ctx.outDir, "ui-hook.json") }), timeoutMs: 900_000 });
    if (r.code !== 0) throw new Error(`--ui-smoke exited ${r.code}: ${ctx.secrets.redact((r.stderr || r.stdout).slice(-400))}`);
    return `--ui-smoke passed (${ctx.secrets.redact(r.stdout.trim().split("\n").pop() ?? "").slice(0, 120)})`;
  });

  await cat.check("keep-for-ui", async () => {
    if (!ctx.opts.keepForUi) skip("opt_in", "no --keep-for-ui");
    if (!hook) skip("needs_ui_hook", "no hook");
    process.stderr.write(`\nsandbox-suite: the test hub stays up for UI QA at ${hook.hubUrl} (hook: ${join(ctx.outDir, "ui-hook.json")}); Ctrl-C or ${ctx.opts.uiWaitS} s ends it and runs the sweep\n`);
    const end = Date.now() + ctx.opts.uiWaitS * 1000;
    while (Date.now() < end && !ctx.aborted) await sleep(500);
    return `kept up ${Math.round((Date.now() - (end - ctx.opts.uiWaitS * 1000)) / 1000)} s for the walkthrough`;
  });
}
