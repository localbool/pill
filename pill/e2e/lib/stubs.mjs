// Stand-ins for the programs a lane drives, for --self-test and the unit
// tests: a `pill-hub` that keeps a small record in a JSON file and speaks the
// real one's command line (init, run, pair, device, cmd, get, secret), a
// stand-in node that marks itself online, and `rcsim` / `runcloud` that log
// what they were asked. None of them reaches a network or a real home.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const crypto = require("node:crypto");
const here = __dirname;
const read = (f, d) => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return d; } };
const VERSION = read(path.join(here, "stub-version"), "0.0.0");
const SCHEMA = Number(read(path.join(here, "stub-schema"), "1"));
const EXTRA = read(path.join(here, "stub-commands"), "").split(",").filter(Boolean);
const BASE = ["project.create","thread.create","thread.send","thread.steer","thread.interrupt","thread.compact","thread.queued_edit","thread.queued_cancel","thread.ask_peer","thread.answer_peer","playbook.create","playbook.copy","playbook.update","outcome.create","outcome.state","item.file","item.close","ask.raise","ask.answer","routine.create","routine.run_now","harness.add","model.add","account.add","account.turn_off","account.turn_on","role.create","workspace.set_timezone","workspace.move_hub","workspace.set_hub_node","hub.local_node","node.pair","device.pair"];
const argv = process.argv.slice(2);
const words = []; const opts = {};
for (let i = 0; i < argv.length; i++) { if (argv[i] === "--data") opts.data = argv[++i]; else if (argv[i].startsWith("--") && ["--workspace","--owner"].includes(argv[i])) opts[argv[i].slice(2)] = argv[++i]; else words.push(argv[i]); }
const D = opts.data || process.env.PILL_HUB_DATA;
const S = path.join(D, "state.json");
const load = () => JSON.parse(fs.readFileSync(S, "utf8"));
const save = (s) => { s.rev++; fs.writeFileSync(S + ".tmp", JSON.stringify(s)); fs.renameSync(S + ".tmp", S); };
const say = (o) => { process.stdout.write(JSON.stringify(o) + "\n"); process.exit(o.ok === false ? 1 : 0); };
const id = (k) => k.slice(0, 3) + "_" + crypto.randomBytes(8).toString("hex");
const online = () => fs.readdirSync(D).filter((f) => f.startsWith("online-")).map((f) => f.slice(7));
switch (words[0]) {
  case "init": {
    fs.mkdirSync(D, { recursive: true });
    if (fs.existsSync(path.join(D, "owner"))) { process.stderr.write("pill-hub: a workspace has already been made here\n"); process.exit(2); }
    fs.writeFileSync(path.join(D, "owner"), "mem_stub");
    fs.writeFileSync(S, JSON.stringify({ rev: 0, schema: SCHEMA, rows: {}, transcripts: {}, devices: [], secrets: [], version: VERSION }));
    say({ ok: true, owner: "mem_stub" });
  }
  case "run": {
    const s = load();
    if (s.schema > SCHEMA) { process.stderr.write("pill-hub: the record is newer than this hub\n"); process.exit(2); }
    s.schema = SCHEMA; s.version = VERSION; s.local = !!(process.env.PILL_HUB_LOCAL_NODE && process.env.PILL_HUB_LOCAL_NODE !== "off");
    save(s);
    if (s.local) fs.writeFileSync(path.join(D, "online-local"), "");
    try { fs.unlinkSync(path.join(D, "hub.sock")); } catch {}
    const srv = net.createServer((c) => c.end());
    srv.listen(path.join(D, "hub.sock"), () => {
      fs.writeFileSync(path.join(D, "clients.addr"), "127.0.0.1:1");
      fs.writeFileSync(path.join(D, "nodes.addr"), "stub:" + D);
      fs.writeFileSync(path.join(D, "hooks.addr"), "127.0.0.1:2");
      process.stderr.write("pill-hub: stub " + VERSION + " up\n");
    });
    const stop = () => { try { fs.unlinkSync(path.join(D, "online-local")); } catch {} srv.close(); process.exit(0); };
    process.on("SIGTERM", stop); process.on("SIGINT", stop);
    setInterval(() => {}, 1 << 30);
    break;
  }
  case "pair": { const s = load(); const n = id("node"); (s.rows.node ||= []).push({ id: n, name: words[1] }); save(s); say({ ok: true, node: n, key: crypto.randomBytes(32).toString("hex") }); }
  case "device": { const s = load(); const d = id("device"); const token = crypto.randomBytes(32).toString("hex"); s.devices.push({ id: d, name: words[1], digest: crypto.createHash("sha256").update(token).digest("hex") }); save(s); say({ ok: true, device: d, token }); }
  case "secret": { const s = load(); s.secrets.push(words[1]); save(s); say({ ok: true }); }
  case "cmd": {
    const name = words[1]; const a = JSON.parse(words[2] || "{}"); const s = load();
    if (![...BASE, ...EXTRA].includes(name)) say({ ok: false, error: "no such command: " + name });
    const kind = name.split(".")[0]; const verb = name.split(".")[1];
    if (["create","add","file","raise","copy"].includes(verb)) {
      const row = { id: id(kind), ...a };
      if (verb === "copy") { const o = (s.rows.playbook || []).find((r) => r.id === a.playbook); Object.assign(row, o, { id: id(kind), scope: { kind: "project", project: a.to_project } }); }
      if (kind === "ask") row.parts = (a.parts || []).map((p, i) => ({ id: "part_" + i, ...p })), row.state = "open";
      (s.rows[kind] ||= []).push(row); save(s);
      say({ ok: true, result: { output: { row: { id: row.id } } } });
    }
    if (name === "thread.send") {
      if (!online().length) say({ ok: true, result: { queued: true } });
      const t = (s.transcripts[a.thread] ||= []);
      const block = t.length + 2;
      t.push({ seq: t.length + 1, block: t.length + 1, entry: { kind: "message", from: { kind: "member" }, text: a.text } });
      for (let i = 0; i < 3; i++) t.push({ seq: t.length + 1, block, open: i < 2, entry: { kind: "text", text: "piece " + (t.length + 1) + ". " } });
      save(s); say({ ok: true, result: {} });
    }
    if (name === "playbook.update") { const r = (s.rows.playbook || []).find((x) => x.id === a.playbook); if (r && a.name) r.name = a.name; save(s); say({ ok: true }); }
    if (name === "ask.answer") { const r = (s.rows.ask || []).find((x) => x.id === a.ask); if (r) r.state = "answered"; save(s); say({ ok: true }); }
    save(s); say({ ok: true, result: {} });
  }
  case "get": {
    const what = words[1]; const q = JSON.parse(words[2] || "{}"); const s = load();
    if (what === "commands") say({ ok: true, result: [...BASE, ...EXTRA].map((name) => ({ name, args: { properties: {} } })) });
    if (what === "reads") say({ ok: true, result: [] });
    if (what === "status") say({ ok: true, result: { revision: s.rev, clients_address: "127.0.0.1:1", nodes_address: "stub:" + D, up_ms: 1, ...(read(path.join(here, "stub-schema"), "") ? { schema_version: s.schema } : {}), stub_version: s.version } });
    if (what === "nodes") { const on = online(); say({ ok: true, result: { nodes: [...(s.rows.node || []), ...(s.local ? [{ id: "local" }] : [])].map((n) => ({ ...n, connected: on.includes(n.id) })), refused: [], last_refused: null, local: s.local ? { state: "running" } : null } }); }
    if (what === "rows") say({ ok: true, result: (s.rows[q.kind] || []).map((row) => ({ row })) });
    if (what === "transcript") say({ ok: true, result: (s.transcripts[q.thread] || []).filter((e) => e.seq > (q.after || 0)).slice(0, q.limit || 1000) });
    if (what === "devices") say({ ok: true, result: s.devices.map((d) => ({ id: d.id, name: d.name, digest: d.digest })) });
    say({ ok: true, result: {} });
  }
  default: process.stderr.write("usage\n"); process.exit(2);
}
`;

const NODE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const a = process.argv.slice(2);
const val = (k) => a[a.indexOf(k) + 1];
const D = String(val("--hub")).replace(/^stub:/, "");
const marker = path.join(D, "online-" + val("--node"));
fs.writeFileSync(marker, "");
process.stdout.write(JSON.stringify({ ready: true }) + "\n");
const stop = () => { try { fs.unlinkSync(marker); } catch {} process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
setInterval(() => {}, 1 << 30);
`;

/** A bin dir with a stub pill-hub, pill-node and stand_in_node. */
export function makeStubBinDir(dir, { version = "0.9.0", schema = null, extraCommands = [] } = {}) {
  mkdirSync(join(dir, "examples"), { recursive: true });
  const exe = (p, body) => {
    writeFileSync(p, `#!${process.execPath}\n${body}`);
    chmodSync(p, 0o755);
  };
  exe(join(dir, "pill-hub"), HUB);
  exe(join(dir, "examples/stand_in_node"), NODE);
  exe(join(dir, "pill-node"), `if (process.argv[2] === "--version") { console.log("pill-node ${version} (stub)"); process.exit(0); }\nsetInterval(() => {}, 1 << 30);\n`);
  writeFileSync(join(dir, "stub-version"), version);
  if (schema !== null) writeFileSync(join(dir, "stub-schema"), String(schema));
  writeFileSync(join(dir, "stub-commands"), extraCommands.join(","));
  return dir;
}

/**
 * Stub rcsim and runcloud: each call appended to `log`; `fail` names runcloud
 * subcommands that exit 1, `hang` ones that start a long sleep (its pid in
 * `<dir>/hang.pid`) and wait on it; `releaseFails` makes the first n releases
 * exit 3 (the control API down). `rcsim list --json` lists the sessions made
 * and not released, with their names.
 */
export function makeStubRunCloud(dir, { log = join(dir, "calls.log"), fail = [], hang = [], createFails = false, releaseFails = 0 } = {}) {
  mkdirSync(dir, { recursive: true });
  const rcsim = join(dir, "rcsim");
  const runcloud = join(dir, "runcloud");
  const sessions = join(dir, "sessions.txt");
  const releases = join(dir, "release-count");
  writeFileSync(
    rcsim,
    `#!/bin/sh
echo "rcsim $*" >> "${log}"
case "$1" in
  create|launch)
    ${createFails ? 'echo \'{"error":"simulator_capacity_unavailable"}\' >&2; exit 1' : `name=""; prev=""; for a in "$@"; do [ "$prev" = "--name" ] && name="$a"; prev="$a"; done
    echo "sim_stub_$2|$2|$name" >> "${sessions}"
    echo '{"id":"sim_stub_'$2'","platform":"'$2'"}'`} ;;
  release)
    n=$(cat "${releases}" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${releases}"
    if [ $n -le ${Number(releaseFails)} ]; then echo "rcsim: control API unavailable" >&2; exit 3; fi
    if [ -f "${sessions}" ]; then grep -v "^$2|" "${sessions}" > "${sessions}.tmp"; mv "${sessions}.tmp" "${sessions}"; fi
    exit 0 ;;
  list)
    printf '['; first=1
    if [ -f "${sessions}" ]; then while IFS='|' read -r id plat name; do [ -z "$id" ] && continue; [ $first = 1 ] || printf ','; first=0; printf '{"id":"%s","platform":"%s","name":"%s"}' "$id" "$plat" "$name"; done < "${sessions}"; fi
    printf ']\n' ;;
  heartbeat) exit 0 ;;
esac
exit 0
`,
  );
  writeFileSync(
    runcloud,
    `#!/bin/sh
echo "runcloud $*" >> "${log}"
for f in ${fail.join(" ")}; do [ "$2" = "$f" ] && { echo '{"error":"stub failure"}' >&2; exit 1; }; done
for f in ${hang.join(" ")}; do [ "$2" = "$f" ] && { sleep 300 & echo $! >> "${join(dir, "hang.pid")}"; wait; exit 0; }; done
case "$2" in
  screenshot) out=""; prev=""; for a in "$@"; do [ "$prev" = "--output" ] && out="$a"; prev="$a"; done; printf 'PNGSTUB' > "$out" ;;
  accessibility-tree) echo '{"nodes":[{"label":"pill.dev"}]}' ;;
esac
exit 0
`,
  );
  chmodSync(rcsim, 0o755);
  chmodSync(runcloud, 0o755);
  return { rcsim, runcloud, log, sessions, hangPid: join(dir, "hang.pid") };
}
