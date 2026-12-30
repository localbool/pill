// Runs the Cloudflare relay (relay-entry.ts over a pill-link checkout's cf/) in workerd until its stdin ends: a child
// process of its own. As pill-link/bench/lib/workerd-host.mjs, whose repository holds the Worker.
//
//   node workerd-host.mjs '{"cfDir":"…","port":9000,"publicUrl":"http://127.0.0.1:9001","work":"…"}'
//
// workerd is run by Miniflare directly, not by `wrangler dev`: that puts a second workerd in front, and every frame
// would cross both. The bindings, variables, limits and compatibility date are cf/wrangler.toml's own (its top level,
// what a bare deploy ships), read by wrangler; the bundle is wrangler's too.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const { cfDir, port, publicUrl, work } = JSON.parse(process.argv[2]);
const need = createRequire(resolve(cfDir, "package.json"));
const { Miniflare, convertV4MiniflareOptions } = need("miniflare");
const wrangler = need("wrangler");
const config = resolve(cfDir, "wrangler.toml");
const entry = join(work, "entry.ts");
const source = readFileSync(new URL("./relay-entry.ts", import.meta.url), "utf8");
writeFileSync(entry, source.replaceAll('"RELAY_SOURCE"', JSON.stringify(resolve(cfDir, "src/index.ts"))));

const out = join(work, "bundle");
const bin = resolve(cfDir, "node_modules/wrangler/bin/wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };
execFileSync(process.execPath, [bin, "deploy", entry, "--config", config, "--env", "", "--dry-run", "--outdir", out], { cwd: cfDir, env, stdio: ["ignore", "ignore", "inherit"] });
const bundle = readdirSync(out).find((f) => f.endsWith(".js"));
if (!bundle) throw new Error(`wrangler left no bundle in ${out}`);

const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(config);
const options = {
  ...workerOptions,
  name: "relay",
  modules: [{ type: "ESModule", path: join(out, bundle) }],
  modulesRoot: out,
  bindings: {
    ...workerOptions.bindings,
    PILL_LINK_PUBLIC_URL: publicUrl,
    // Fair use bounds abuse of a hosted relay (a hub's bytes past 2 GiB at 100 MiB/s); a benchmark is past it in a minute.
    PILL_LINK_HUB_BYTES_BURST: String(2 ** 40),
    PILL_LINK_HUB_BYTES_PER_SEC: String(2 ** 40),
  },
  host: "127.0.0.1",
  port,
  // Where every request says it is from. Left out, Miniflare asks Cloudflare where this machine is.
  cf: { colo: "DXB", continent: "AS", country: "AE", longitude: "55.30", latitude: "25.26" },
  telemetry: { enabled: false },
};
delete options.modulesRules;
// wrangler still says a Worker's options in Miniflare 4's words.
const mf = new Miniflare(convertV4MiniflareOptions(options));
await mf.ready;
console.log(JSON.stringify({ ready: true }));
process.stdin.on("end", () => mf.dispose().then(() => process.exit(0))).resume();
