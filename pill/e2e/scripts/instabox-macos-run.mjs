#!/usr/bin/env node
// Runs a command on a cloud macOS sandbox through Pill's own heavy-job path,
// from an isolated, ephemeral test hub — never the owner's hub. Meant for a
// kept Linux build sandbox (boat.dev): the test hub and its bundled local
// pill-node run there on a fixed data folder, the macOS provider plugin
// (pill-sandbox-instabox) is registered as a member would (its key into the
// hub's store on stdin, then sandbox_provider.add + Allow macOS), and every
// Mac job is a `job.start` with `sandbox: { provider, os: "macos" }`.
//
// The data folder outlives each call, so one kept Mac serves several calls:
//
//   KEY_FILE=/path/key node instabox-macos-run.mjs up     --data D --plugin P
//   node instabox-macos-run.mjs start   --data D --folder F --cmd "..." [--pull a,b] [--ttl 28800] [--timeout 21600]
//   node instabox-macos-run.mjs exec    --data D --folder F --cmd "..." [--pull a,b] [--no-upload]
//   node instabox-macos-run.mjs destroy --data D
//   node instabox-macos-run.mjs status  --data D
//
// `up` reads the key file once, stores it in the test hub and deletes the
// file. `start` makes the kept Mac (`keep: true`, bounded by `ttl_s`);
// `exec` runs in it again; `destroy` lets it go and forgets the key. Each
// call boots the hub, does its one thing and stops it. Pulled files land in
// the uploaded folder. Nothing here prints the key.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { locateBinaries, madeId } from "../lib/hub.mjs";
import { scrubEnv } from "../lib/sandbox.mjs";
import { sleep } from "../lib/proc.mjs";
import { bootHub } from "../sandbox-provider-suite/lib/hubenv.mjs";

const PROVIDER_NAME = "instabox.sh";

function args(argv) {
  const o = { _: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected ${a}`);
    const k = a.slice(2);
    if (["no-upload"].includes(k)) o[k] = true;
    else o[k] = argv[++i];
  }
  if (!o.data) throw new Error("--data is needed");
  return o;
}

function runFor(root) {
  const dirs = { root, hubData: join(root, "hub-data"), home: join(root, "home"), tmp: join(root, "tmp") };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  return {
    ...dirs,
    env(extra = {}) {
      return { ...scrubEnv(process.env), HOME: dirs.home, PILL_NODE_REAL_HOME: dirs.home, TMPDIR: dirs.tmp, LANG: "C.UTF-8", PILL_E2E_RUN: "instabox-macos", ...extra };
    },
  };
}

const statePath = (o) => join(o.data, "state.json");
const loadState = (o) => (existsSync(statePath(o)) ? JSON.parse(readFileSync(statePath(o), "utf8")) : {});
const saveState = (o, s) => writeFileSync(statePath(o), JSON.stringify(s, null, 2));
const log = (...a) => console.error("[instabox-macos]", ...a);

async function withHub(o, fn) {
  const run = runFor(resolve(o.data));
  const bins = locateBinaries(o["bin-dir"] ?? process.env.PILL_E2E_BIN_DIR);
  if (!bins.hub || !bins.node) throw new Error(`pill-hub and pill-node are needed in ${o["bin-dir"] ?? "PILL_E2E_BIN_DIR"}`);
  const secrets = new Set();
  const hub = await bootHub(run, bins, { secrets });
  try {
    await hub.nodeOnline(120_000);
    return await fn(hub, run);
  } finally {
    await hub.stop().catch(() => null);
  }
}

async function up(o) {
  const keyFile = process.env.KEY_FILE;
  if (!keyFile || !existsSync(keyFile)) throw new Error("KEY_FILE must name the key's file");
  if (!o.plugin || !existsSync(o.plugin)) throw new Error("--plugin must name pill-sandbox-instabox");
  const key = readFileSync(keyFile, "utf8").trim();
  rmSync(keyFile, { force: true });
  if (!key) throw new Error("the key file was empty");
  await withHub(o, async (hub) => {
    const p = (await hub.provider(PROVIDER_NAME)) ?? (await hub.addProvider({ program: resolve(o.plugin), name: PROVIDER_NAME, credential: key, heavy: true }));
    const upd = await hub.cmd("sandbox_provider.update", { provider: p.id, allow_macos: true });
    if (!upd.ok) throw new Error(`Allow macOS: ${JSON.stringify(upd).slice(0, 300)}`);
    const t = await hub.threadWithMachine("wave1c macOS", { prefix: "wave1c" });
    await hub.turn(t.thread, "Say hi.", 180_000);
    const desc = (await hub.provider(PROVIDER_NAME)) ?? {};
    saveState(o, { provider: p.id, project: t.project, thread: t.thread, macos: desc?.described?.resources?.macos ?? desc?.resources?.macos ?? null });
    log(`provider ${p.id} (allow_macos on), thread ${t.thread}`);
    console.log(JSON.stringify({ ok: true, provider: p.id, thread: t.thread }));
  });
}

async function job(o, { keep }) {
  const s = loadState(o);
  if (!s.provider || !s.thread) throw new Error("run `up` first");
  if (!keep && !s.sandbox) throw new Error("no kept Mac: run `start` first");
  if (!o.cmd) throw new Error("--cmd is needed");
  const pull = o.pull ? String(o.pull).split(",").map((x) => x.trim()).filter(Boolean) : [];
  return withHub(o, async (hub) => {
    const sandbox = { provider: s.provider, os: "macos", timeout_s: Number(o.timeout ?? 21600) };
    if (keep) Object.assign(sandbox, { keep: true, ttl_s: Number(o.ttl ?? 28800) });
    else sandbox.sandbox = s.sandbox;
    if (o["no-upload"]) sandbox.upload = false;
    else if (o.folder) sandbox.folder = resolve(o.folder);
    // Pulled files land in the uploaded folder (a `to` outside it would wait on a member's yes).
    if (pull.length) sandbox.pull = { paths: pull };
    const t0 = Date.now();
    const started = await hub.jobStart({ thread: s.thread, command: o.cmd, sandbox });
    if (!started.id) throw new Error(`job.start: ${JSON.stringify(started.out).slice(0, 600)}`);
    log(`job ${started.id} started`);
    // Watch the row for the Mac's id as soon as it is made, so a later call can always destroy it.
    let row = null;
    for (;;) {
      row = await hub.job(started.id);
      if (row?.sandbox_id && row.sandbox_id !== s.sandbox && keep) {
        s.sandbox = row.sandbox_id;
        saveState(o, s);
        log(`kept Mac ${s.sandbox}`);
      }
      if (row && !["queued", "running", "starting", "asked"].includes(row.state)) break;
      await sleep(5_000);
    }
    const text = await hub.jobOutput(started.id);
    s.jobs = [...(s.jobs ?? []), { id: started.id, cmd: o.cmd.slice(0, 200), state: row.state, exit: row.exit_code, ms: Date.now() - t0 }];
    if (keep && row.sandbox_id) s.sandbox = row.sandbox_id;
    saveState(o, s);
    process.stdout.write(text.slice(-200_000));
    log(`job ${started.id}: ${row.state} exit ${row.exit_code} in ${Math.round((Date.now() - t0) / 1000)} s${row.reason ? ` (${row.reason})` : ""}; kept Mac ${s.sandbox ?? "none"}`);
    return row.exit_code ?? 1;
  });
}

async function destroy(o) {
  const s = loadState(o);
  await withHub(o, async (hub) => {
    if (s.sandbox) {
      const r = await hub.read("sandbox.destroy", { sandbox: s.sandbox, provider: s.provider });
      log(`sandbox.destroy ${s.sandbox}: ${JSON.stringify(r).slice(0, 400)}`);
      if (!r.ok) throw new Error("destroy failed");
      s.destroyed = s.sandbox;
      delete s.sandbox;
      saveState(o, s);
    } else log("no kept Mac recorded");
    const live = await hub.read("sandboxes.list", { provider: s.provider, list: "live", per_page: 50 });
    console.log(JSON.stringify({ ok: true, destroyed: s.destroyed ?? null, live: live?.result ?? live }));
  });
  // The hub's key store holds the provider's key: gone once the Mac is.
  for (const f of ["keys.db", "keys.db-wal", "keys.db-shm", "local.key"]) rmSync(join(resolve(o.data), "hub-data", f), { force: true });
}

async function status(o) {
  const s = loadState(o);
  await withHub(o, async (hub) => {
    const live = s.provider ? await hub.read("sandboxes.list", { provider: s.provider, list: "live", per_page: 50 }) : null;
    console.log(JSON.stringify({ state: s, live: live?.result ?? live }, null, 2));
  });
}

const o = args(process.argv.slice(2));
const verbs = { up, start: (x) => job(x, { keep: true }), exec: (x) => job(x, { keep: false }), destroy, status };
if (!verbs[o._]) throw new Error(`verb is one of ${Object.keys(verbs).join(", ")}`);
const code = await verbs[o._](o);
process.exit(typeof code === "number" ? code : 0);
