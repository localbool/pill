// Secret leases (NI-W4) against real vaults: the real `bao` and `bw`, installed by Pill's own installer at the pinned
// versions, a real OpenBao server and a real Vaultwarden one (Docker), a real `pill-hub` (with `vault_lease` on) and a
// real `pill-node` that keeps the vaults and runs what a lease is given to. Nothing of a vault is faked.
//
// What stands in: the agent alone. `stand_in_node` makes the thread's tool calls (`ask_raise`, `integration_exec`,
// `job_start`) as its harness would; no model runs. The member's steps go to the hub's socket, as his app's do.
//
//   cd pill && cargo build --release -p pill-hub && cargo build --release -p pill-sync --example stand_in_node
//   cargo build --release --manifest-path crates/node/Cargo.toml --bin pill-node --target-dir target
//   node e2e/vault-lease-live.mjs [--only bao|bw] [--bin-dir DIR] [--out report.json] [--keep]
//
// `--setup-only` needs no build: the real Vaultwarden, account, items and pinned `bw` (its download checked against the
// manifest's sha256), each step the node takes run by hand. It says whether a full run can start, and nothing of Pill.
//
// Needs Docker, openssl and the network. Every account, key and value is made up here and gone with the run.
//
// Trust: both servers use a certificate of the run's own authority, named to the node by SSL_CERT_FILE alone, as a
// machine whose member trusts one names it. The node passes it on to `bao`, and to `bw` under the name it reads
// (NODE_EXTRA_CA_CERTS). Both programs run as installed: nothing stands in front of either.
//
// Exit 0: every check passed. 1: one failed. 2: something it needs is missing, or a real server or program did not run.

import { execFileSync } from "node:child_process";
import { createCipheriv, createHash, createHmac, generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { locateBinaries, madeId, openCommandSocket, startHub, waitNodeOnline } from "./lib/hub.mjs";
import { createSandbox, freePort } from "./lib/sandbox.mjs";
import { runCommand, sleep, startProcess } from "./lib/proc.mjs";
import { MOCK, createProject, createThread, seedMinimal } from "./lib/workspace.mjs";

const BITWARDEN = JSON.parse(readFileSync(new URL("../plugins/integrations/bitwarden/pill-plugin.json", import.meta.url), "utf8"));
const VAULTWARDEN = process.env.PILL_VAULTWARDEN_IMAGE || "vaultwarden/server:latest";
// By its number: not every machine knows the name `localhost`.
const HOST = "127.0.0.1";
const TARGET = { integration: "duckdb", host: "extensions.duckdb.org" };

// ------------------------------------------------------------------ report

const report = { started: new Date().toISOString(), checks: [], timings: {}, notes: {} };
const t0 = Date.now();
const say = (line) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`);
function check(name, ok, detail = "") {
  report.checks.push({ name, ok: !!ok, ...(detail ? { detail: clean(String(detail)).slice(0, 600) } : {}) });
  say(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? `: ${clean(String(detail)).slice(0, 600)}` : ""}`);
  return !!ok;
}
const note = (key, value) => {
  report.notes[key] = value;
  say(`note ${key}: ${clean(typeof value === "string" ? value : JSON.stringify(value))}`);
};
const time = (key, ms) => ((report.timings[key] ??= []).push(ms), say(`time ${key}: ${ms} ms`), ms);
class Blocked extends Error {}

/** Every made-up secret, by a name that may be printed. None is ever printed, and each is looked for at the end. */
const secrets = new Map();
const secret = (name, value) => (secrets.set(name, value), value);
const word = (prefix) => `${prefix}-${randomBytes(12).toString("hex")}`;
const clean = (text) => [...secrets].reduce((said, [name, value]) => said.split(value).join(`<${name}>`), text);
const md5 = (text) => createHash("md5").update(text).digest("hex");

// ------------------------------------------------------------------ the world

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = flag("--only");

function certificates(dir) {
  mkdirSync(dir, { recursive: true });
  const ssl = (...a) => execFileSync("openssl", a, { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Pill live test CA", "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE");
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${HOST}`, "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(dir, "san"), `subjectAltName=IP:${HOST}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  ssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "san", "-out", "server.pem");
  chmodSync(join(dir, "server.key"), 0o644); // read by the container's own user
  const system = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt"].find(existsSync);
  writeFileSync(join(dir, "bundle.pem"), `${system ? readFileSync(system, "utf8") : ""}\n${readFileSync(join(dir, "ca.pem"), "utf8")}`);
  return { dir, ca: join(dir, "ca.pem"), bundle: join(dir, "bundle.pem"), cert: join(dir, "server.pem"), key: join(dir, "server.key") };
}

/** One HTTPS request to a server of the run's own: `{ status, body }`. */
function ask(tls, port, method, path, { json, form, token, client } = {}) {
  const body = json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined;
  return new Promise((res, rej) => {
    const headers = { ...(json !== undefined ? { "content-type": "application/json" } : form ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(client ? { "bitwarden-client-version": client } : {}), ...(body ? { "content-length": Buffer.byteLength(body) } : {}) };
    const req = https.request({ host: HOST, port, method, path, headers, ca: readFileSync(tls.ca), timeout: 15_000 }, (r) => {
      let text = "";
      r.setEncoding("utf8");
      r.on("data", (d) => (text += d));
      r.on("end", () => {
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {}
        res({ status: r.statusCode, body: parsed ?? text });
      });
    });
    req.on("timeout", () => req.destroy(new Error("no answer in 15 s")));
    req.on("error", rej);
    req.end(body);
  });
}

async function until(what, test, ms = 60_000, every = 200) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      last = await test();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    if (Date.now() > end) throw new Error(`${what}: not in ${ms} ms (${clean(JSON.stringify(last) ?? "").slice(0, 400)})`);
    await sleep(every);
  }
}

/** The agent: a paired node that makes a thread's tool calls. */
async function startAgent(hub) {
  const paired = await hub.pair("The agent's side");
  const proc = startProcess(hub.bins.standIn, ["--hub", hub.nodesAddr, "--node", paired.node, "--key", paired.key, "--carries", JSON.stringify(MOCK.carries)], { env: hub.env, input: null, keep: 4_000_000 });
  await proc.waitFor((out) => out.includes('"ready"'), 30_000, "ready");
  let n = 0;
  const op = async (request, ms = 180_000) => {
    const id = `op-${++n}`;
    proc.child.stdin.write(`${JSON.stringify({ id, ...request, within_ms: ms })}\n`);
    const line = await proc.waitFor((out) => out.split("\n").find((l) => l.includes(`"${id}"`)), ms + 5_000, `an answer to ${request.op}`);
    return JSON.parse(line);
  };
  return {
    id: paired.node,
    op,
    /** What a tool of the thread's answered: `{ said }` or `{ error }`. */
    async tool(thread, tool, args) {
      const r = await op({ op: "tool", thread, tool, arguments: args });
      if (r.error) return { error: String(r.error) };
      const text = r.ok?.content ?? r.content ?? "";
      try {
        return { said: JSON.parse(text), text };
      } catch {
        return { said: text, text };
      }
    },
    stop: () => proc.stop(5_000),
    proc,
  };
}

const world = {};
async function setup() {
  for (const tool of ["docker", "openssl"]) if ((await runCommand("sh", ["-c", `command -v ${tool}`], { env: process.env })).code !== 0) throw new Blocked(`no ${tool} on this machine`);
  const bins = locateBinaries(flag("--bin-dir"));
  if (!bins.hub || !bins.node || !bins.standIn) throw new Blocked(`pill-hub, pill-node and stand_in_node are needed in ${bins.dir}`);
  const sandbox = createSandbox({ keep: args.includes("--keep") });
  const tls = certificates(join(sandbox.root, "tls"));
  const trust = { SSL_CERT_FILE: tls.bundle };
  const hub = await startHub(sandbox, { bins, extraEnv: { PILL_HUB_FEATURES: "vault_lease", PILL_HUB_HARNESSES: "off", ...trust } });
  Object.assign(world, { bins, sandbox, tls, hub });
  const paired = await hub.pair("The machine that keeps the vaults");
  const nodeEnv = sandbox.env({
    PILL_HUB: /^(ws|wss|unix):/.test(hub.nodesAddr) ? hub.nodesAddr : `ws://${hub.nodesAddr}`,
    PILL_NODE_ID: paired.node,
    PILL_NODE_KEY: paired.key,
    PILL_NODE_DATA: sandbox.nodeData,
    PILL_ENGINE_PORT: String(await freePort()),
    PILL_MACOS_COALITION_POOL: "0",
    PILL_OS_PERMISSIONS_PROBE: "0",
    RUST_LOG: "info",
    ...trust,
  });
  world.nodeProc = startProcess(bins.node, ["run"], { env: nodeEnv, keep: 4_000_000 });
  world.node = paired.node;
  await waitNodeOnline(hub, paired.node, 90_000);
  await seedMinimal(hub);
  world.agent = await startAgent(hub);
  await waitNodeOnline(hub, world.agent.id, 30_000);
  const sock = await openCommandSocket(hub.data, { conns: 2 });
  world.sock = sock;
  /** The member's own step. Its words go by the socket, never on a command line. */
  world.member = async (name, a) => {
    const r = await sock.cmd(name, a);
    const out = r?.result?.output ?? r?.output ?? r?.result;
    return r?.ok && out?.ok !== false ? { ok: true, out, raw: r } : { ok: false, error: clean(String(r?.error ?? out?.error ?? JSON.stringify(r))), raw: r };
  };
  const project = await createProject(hub, "Live vaults");
  world.project = project;
  world.thread = await createThread(hub, project, "Rotate the keys", { target: `node:${world.agent.id}`, first_message: "go" });
  const turn = await world.agent.op({ op: "turn", thread: world.thread }, 60_000);
  if (turn.error) throw new Error(`the agent's turn did not start: ${turn.error}`);
  await must("node.remote_commands_configure", { node: world.node, enabled: true });
  // What a lease is given to: a program that says what it was given.
  await install(TARGET.integration);
  await must("integration.connect", { integration_id: TARGET.integration, default_node: world.node });
  const target = await must("integration.profile_add", { integration_id: TARGET.integration, name: "Work", slug: "work", account_label: "work", node: world.node }).catch(() => null);
  if (target) await world.member("integration.profile_test", { integration_id: TARGET.integration, profile_id: idOf(target) });
  await must("integration.set_access", { place: { kind: "project", project }, integration_id: TARGET.integration, all_profiles: true, max_capability_tier: "standard" });
}

const idOf = (r) => madeId(r.raw) ?? r.out?.row?.id ?? null;
async function must(name, a) {
  const r = await world.member(name, a);
  if (!r.ok) throw new Error(`${name}: ${r.error}`);
  return r;
}

async function install(id) {
  const at = Date.now();
  const r = await must("integration.install", { integration_id: id, node_id: world.node });
  time(`install.${id}`, Date.now() - at);
  report.notes[`${id}.version`] = r.out?.version ?? null;
  return r;
}

/** Where the node put a program it installed. */
function installed(program) {
  const found = execFileSync("find", [world.sandbox.nodeData, "-name", program, "(", "-type", "f", "-o", "-type", "l", ")", "-perm", "-u+x"], { encoding: "utf8" }).split("\n").filter(Boolean);
  const bin = found.find((p) => basename(dirname(p)) === "bin") ?? found[0];
  if (!bin) throw new Blocked(`${program} is not where the node keeps its programs`);
  return bin;
}

// ------------------------------------------------------------------ leases

const askRow = async (id) => (await world.hub.rows("ask")).find((row) => row.id === id);
const leaseOf = (row, part) => row?.parts?.find((p) => p.id === part)?.spec ?? {};

/** The agent asks for one item: `{ ask, part }`. `chain`: behind two questions, `go` and an optional `how`. */
async function raise(vault, item, { env = "LEASED_VALUE", chain = false, integration = TARGET.integration, ref } = {}) {
  const lease = { kind: "secret_lease", vault_integration: vault.integration, vault_profile_id: vault.profile, item_name: item, target_host: TARGET.host, ttl_secs: 600, why: "Check the live lease", env, ...(ref ? { item_ref: ref } : {}), ...(integration ? { target_integration: integration } : {}) };
  const parts = chain
    ? [
        { id: "go", kind: "approve", action: "Go ahead", does: "Starts the check", where: "Here", undo: "Stop it" },
        { id: "how", kind: "choice", question: "How does it sign in?", required: false, options: [{ id: "key", label: "With the key", consequence: "The key is lent." }, { id: "skip", label: "Skip it", consequence: "Nothing is lent." }], when: { equals: { part: "go", value: "yes" } } },
        { id: "lease", required: false, when: { selected: { part: "how", option: "key" } }, ...lease },
      ]
    : [{ id: "lease", ...lease }];
  const r = await world.agent.tool(world.thread, "ask_raise", { title: `Lend ${item}?`.slice(0, 80), context: "A live check of one lease: it reads one item, gives it to one run, and locks the vault again.", blocking: false, parts });
  if (r.error) return { error: r.error };
  return { ask: r.said?.output?.ask?.id ?? r.said?.ask?.id, part: "lease" };
}

const unlock = async (vault, { ask, part }, credential = vault.credential(), ttl = 120) => {
  const at = Date.now();
  const r = await world.member("integration.secret_lease_unlock", { ask, part, credential, ttl_secs: ttl });
  return { ...r, ms: Date.now() - at };
};
const answer = (ask, part, value) => world.member("ask.answer", { ask, part, value, through: "web" });

/** Yes to a lease: how it stands once its item is read, or its read failed. */
async function approve({ ask, part }) {
  const at = Date.now();
  const yes = await answer(ask, part, { kind: "yes" });
  if (!yes.ok) return { error: yes.error };
  const row = await until("the vault shown locked again after the yes", async () => {
    const spec = leaseOf(await askRow(ask), part);
    return spec.vault_state === "locked" && spec.lease_id ? spec : null;
  });
  return { spec: row, ms: Date.now() - at, lease: { ask, lease_id: row.lease_id } };
}

/** What the target program was given: its length and digest prove it, and its own words for it come back hidden. */
const SHOWS = "select length(getenv('LEASED_VALUE')) as len, md5(getenv('LEASED_VALUE')) as md5, getenv('LEASED_VALUE') as raw, to_base64(getenv('LEASED_VALUE')::blob) as b64";
const run = (lease) => world.agent.tool(world.thread, "integration_exec", { integration: TARGET.integration, args: ["-json", "-c", SHOWS], ...(lease ? { secret_lease: lease } : {}) });

function gaveIt(name, ran, value) {
  const text = ran.text ?? ran.error ?? "";
  const out = ran.said?.stdout ?? "";
  check(`${name}: the run was given the real value`, out.includes(md5(value)), text);
  check(`${name}: no form of it in what the run gave back`, !!out && !text.includes(value) && !text.includes(Buffer.from(value).toString("base64")), text);
}

/** One vault through every step: `vault` says how it is reached and what it keeps. */
async function exercise(vault) {
  const k = vault.key;
  // Two questions before it, answered one at a time as the app sends them, with the vault opened first.
  const first = await raise(vault, vault.item, { chain: true });
  if (!check(`${k}: the agent's ask is raised`, first.ask, first.error)) return;
  const opened = await unlock(vault, first);
  if (!check(`${k}: the vault opens with the member's credential`, opened.ok, opened.error)) return;
  time(`${k}.unlock`, opened.ms);
  check(`${k}: go`, (await answer(first.ask, "go", { kind: "yes" })).ok);
  await sleep(1_500);
  check(`${k}: still open between two answers`, leaseOf(await askRow(first.ask), "lease").vault_state === "unlocked");
  check(`${k}: how`, (await answer(first.ask, "how", { kind: "chosen", options: ["key"] })).ok);
  const lent = await approve(first);
  if (!check(`${k}: approved, its one item read, the vault locked again`, lent.spec?.lease_status === "active", lent.error ?? JSON.stringify(lent.spec))) return;
  time(`${k}.read_and_lock`, lent.ms);
  await vault.locked("after a read");
  // A run of the target program, then nothing: a lease is used once.
  gaveIt(`${k}: integration_exec`, await run(lent.lease), vault.value);
  const again = await run(lent.lease);
  check(`${k}: the lease is used once`, /used already/.test(again.error ?? ""), again.error ?? again.text);
  // A job on the machine that keeps the vault (its owner lets the thread run commands there).
  const second = await raise(vault, vault.item, { integration: null });
  const reopened = await unlock(vault, second);
  check(`${k}: opened again for another lease`, reopened.ok, reopened.error);
  if (reopened.ok) time(`${k}.unlock`, reopened.ms);
  const forJob = await approve(second);
  check(`${k}: a second lease`, forJob.spec?.lease_status === "active", forJob.error);
  if (forJob.lease) await job(k, forJob.lease, vault.value);
  // What must not work.
  const wrong = await raise(vault, vault.item);
  const bad = await unlock(vault, wrong, vault.wrong);
  check(`${k}: a wrong credential opens nothing`, !bad.ok && !clean(bad.error).includes("<"), bad.error);
  note(`${k}.wrong_credential_says`, bad.error ?? "");
  await vault.locked("after a wrong credential");
  const missing = await raise(vault, vault.missing);
  check(`${k}: opened for an item that is not there`, (await unlock(vault, missing)).ok);
  const none = await approve(missing);
  check(`${k}: an item not found ends its lease and locks the vault`, none.spec?.lease_status === "revoked" && none.spec?.vault_state === "locked", JSON.stringify(none.spec ?? none.error));
  await vault.locked("after a failed read");
  for (const [item, value] of vault.more ?? []) {
    const one = await raise(vault, item);
    const o = await unlock(vault, one);
    if (!check(`${k}: ${item}: opened`, o.ok, o.error)) continue;
    const got = await approve(one);
    if (!check(`${k}: ${item}: read`, got.spec?.lease_status === "active", JSON.stringify(got.spec ?? got.error))) continue;
    const wanted = typeof value === "function" ? value() : [value];
    const ran = await run(got.lease);
    check(`${k}: ${item}: the value given is that part's`, wanted.some((v) => (ran.said?.stdout ?? "").includes(md5(v))), ran.text ?? ran.error);
  }
  for (const [item, ref] of vault.refused ?? []) {
    const one = await raise(vault, item, { ref });
    if (one.error) {
      check(`${k}: ${item}: refused as it is asked`, true);
      continue;
    }
    check(`${k}: ${item}: opened`, (await unlock(vault, one)).ok);
    const got = await approve(one);
    check(`${k}: ${item}: never read as something else`, got.spec?.lease_status === "revoked", JSON.stringify(got.spec ?? got.error));
  }
  // Lock now, then a yes: nothing is lent.
  const held = await raise(vault, vault.item);
  check(`${k}: opened, to be locked`, (await unlock(vault, held)).ok);
  check(`${k}: Lock now`, (await world.member("integration.secret_lease_lock", { ask: held.ask, part: held.part })).ok);
  await sleep(1_500);
  await vault.locked("after Lock now");
  check(`${k}: a yes after Lock now lends nothing`, !(await answer(held.ask, held.part, { kind: "yes" })).ok);
}

async function job(k, lease, value) {
  // printenv and md5sum: its value goes through the job's own output, which must hide it.
  const command = `printf %s "$LEASED_VALUE" | md5sum; echo "raw=$LEASED_VALUE"; printf %s "$LEASED_VALUE" | base64 -w0; echo`;
  const start = { node: world.node, command, secret_leases: [{ ...lease, target_host: TARGET.host }], idempotency_key: `live-${lease.lease_id}`, thread: world.thread };
  const asked = await world.agent.tool(world.thread, "job_start", start);
  // Run at once where the thread's approvals let it, else asked of the member first: either way under its lease.
  const made = (r) => r.said?.output?.row?.id ?? r.said?.output?.ask?.id;
  if (!check(`${k}: job_start with a lease is taken`, made(asked), asked.error ?? asked.text)) return;
  note(`${k}.job`, asked.said.output.kind);
  const twice = await world.agent.tool(world.thread, "job_start", start);
  check(`${k}: the same job_start again is given its first answer`, made(twice) === made(asked) && twice.said?.replayed === true, twice.error ?? twice.text);
  const ask = asked.said.output.ask;
  if (ask) {
    const yes = await answer(ask.id, ask.parts[0].id, { kind: "yes" });
    check(`${k}: the member's yes to the job`, yes.ok, yes.error);
  }
  const row = await until("the job's end", async () => (await world.hub.rows("job")).find((j) => Object.values(j.secrets ?? {}).includes(`lease:${lease.lease_id}`) && ["done", "failed", "stopped"].includes(j.state)), 60_000).catch((e) => ({ log: e.message }));
  const read = row.id ? await world.agent.tool(world.thread, "job_output", { job: row.id, from: "head" }) : {};
  const text = (read.said?.chunks ?? []).map((c) => c.text).join("");
  check(`${k}: the job ran with the real value`, row.state === "done" && text.includes(md5(value)), `${row.state} ${row.log} ${text}`);
  check(`${k}: no form of it in what the job printed`, !!text && !text.includes(value) && !text.includes(Buffer.from(value).toString("base64")), text);
  const spent = await world.agent.tool(world.thread, "job_start", start);
  check(`${k}: and again once its lease is spent`, made(spent) === made(asked), spent.error ?? spent.text);
}

/** The profile removed while its vault is open: nothing of it is left, at once and after its deadline. */
async function removal(vault) {
  const k = vault.key;
  const one = await raise(vault, vault.item);
  const o = await unlock(vault, one, vault.credential(), 30);
  check(`${k}: opened, its profile then removed`, o.ok, o.error);
  const folder = vault.folder();
  check(`${k}: its profile has a folder on the machine`, existsSync(folder), folder);
  // While its vault is open, before the folder goes: what its own program keeps there. `kept` is the profile's own
  // sign-in, which it must keep to sign in at all.
  const { files, found } = heldIn(folder, vault.kept);
  note(`${k}.profile_files`, files);
  check(`${k}: nothing of the vault in its profile's own folder, its vault open`, found.length === 0, found.join("; "));
  const gone = await world.member("integration.profile_remove", { profile: vault.profile });
  check(`${k}: the profile is removed`, gone.ok, gone.error);
  await until("its folder gone", () => !existsSync(folder), 20_000).catch(() => null);
  check(`${k}: its folder is gone`, !existsSync(folder));
  const late = await answer(one.ask, one.part, { kind: "yes" });
  await sleep(33_000);
  check(`${k}: past the unlock's deadline no folder is made again`, !existsSync(folder), JSON.stringify(late.ok));
  const spec = leaseOf(await askRow(one.ask), one.part);
  check(`${k}: a yes after the removal lends nothing`, spec.lease_status !== "active", JSON.stringify(spec));
}

const profileFolder = (integration, slug) => () => {
  const found = execFileSync("find", [world.sandbox.nodeData, "-type", "d", "-path", `*profiles/${integration}/${slug}`], { encoding: "utf8" }).split("\n").filter(Boolean);
  return found[0] ?? join(world.sandbox.nodeData, "no-such-profile", integration, slug);
};

// ------------------------------------------------------------------ OpenBao

async function openbao() {
  await install("openbao");
  const bao = installed("bao");
  const port = await freePort();
  const dir = join(world.sandbox.root, "openbao-server");
  mkdirSync(dir, { recursive: true });
  // Its own home: a dev server writes its root token to `~/.vault-token` there, never where the check looks for one.
  const config = join(dir, "server.hcl");
  writeFileSync(config, `storage "inmem" {}\ndisable_mlock = true\nlistener "tcp" {\n  address = "127.0.0.1:${port}"\n  tls_cert_file = "${world.tls.cert}"\n  tls_key_file = "${world.tls.key}"\n}\n`);
  const env = { PATH: process.env.PATH, HOME: dir, BAO_ADDR: `https://${HOST}:${port}`, BAO_CACERT: world.tls.ca };
  const server = startProcess(bao, ["server", `-config=${config}`], { env });
  world.stops.push(() => server.stop(5_000));
  const cli = async (a, extra = {}, input) => {
    const r = await runCommand(bao, a, { env: { ...env, ...extra }, input, timeoutMs: 30_000 });
    if (r.code !== 0) throw new Blocked(`the real bao server: bao ${a[0]} ${a[1] ?? ""}: ${clean((r.stderr || r.stdout).slice(-500))}`);
    return r.stdout.trim();
  };
  await until("the OpenBao server", async () => (await ask(world.tls, port, "GET", "/v1/sys/seal-status")).status === 200, 30_000).catch((e) => {
    throw new Blocked(`the real OpenBao server did not start: ${e.message} ${clean(server.stderr.slice(-600))}`);
  });
  const init = JSON.parse(await cli(["operator", "init", "-key-shares=1", "-key-threshold=1", "-format=json"]));
  secret("bao unseal key", init.unseal_keys_b64[0]);
  const admin = { BAO_TOKEN: secret("bao root token", init.root_token) };
  await cli(["operator", "unseal", init.unseal_keys_b64[0]]);
  note("bao.server", JSON.parse(await cli(["status", "-format=json"])).version);
  // A namespace of its own, KV v2, and a token that may read one path for ten minutes.
  await cli(["namespace", "create", "team"], admin);
  const team = { ...admin, BAO_NAMESPACE: "team" };
  await cli(["secrets", "enable", "-path=secret", "-version=2", "kv"], team);
  const value = secret("bao api_key", word("bao-api-key"));
  const other = secret("bao other", word("bao-other"));
  await cli(["kv", "put", "secret/app", "api_key=-"], team, value);
  await cli(["kv", "patch", "secret/app", `other=${other}`], team);
  await cli(["kv", "put", "secret/single", `only=${other}`], team);
  await cli(["policy", "write", "reads", "-"], team, 'path "secret/data/app" { capabilities = ["read"] }\npath "secret/data/single" { capabilities = ["read"] }\npath "secret/data/gone" { capabilities = ["read"] }\npath "sys/internal/ui/mounts/*" { capabilities = ["read"] }\n');
  const token = secret("bao token", await cli(["token", "create", "-policy=reads", "-ttl=30m", "-field=token"], team));

  await must("integration.connect", { integration_id: "openbao", default_node: world.node });
  const p = await must("integration.profile_add", { integration_id: "openbao", name: "Team", slug: "team", account_label: "team", node: world.node, fields: { address: `https://${HOST}:${port}`, namespace: "team" } });
  const profile = idOf(p);
  const tested = await world.member("integration.profile_test", { integration_id: "openbao", profile_id: profile });
  check("bao: Test connection reaches the server", tested.ok, tested.error);
  const vault = {
    key: "bao",
    integration: "openbao",
    profile,
    item: "secret/app#api_key",
    value,
    credential: () => token,
    wrong: secret("bao wrong token", word("s.wrong")),
    missing: "secret/gone#api_key",
    more: [
      ["secret/app#other", other],
      ["secret/single", other],
    ],
    refused: [["secret/app#nothing"], ["secret/app"]],
    folder: profileFolder("openbao", "team"),
    // Nothing is told the server: the token is dropped from the node's memory, so a yes with no unlock reads nothing.
    async locked(when) {
      const one = await raise(vault, vault.item);
      check(`bao: locked ${when}: no yes without an unlock`, !(await answer(one.ask, one.part, { kind: "yes" })).ok);
    },
  };
  await exercise(vault);
  await removal(vault);
  const files = execFileSync("find", [world.sandbox.root, "-name", ".vault-token"], { encoding: "utf8" }).trim();
  check("bao: no ~/.vault-token anywhere", !files && !existsSync(join(process.env.HOME ?? "/nonexistent", ".vault-token")), files);
}

// ------------------------------------------------------------------ Bitwarden

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
/** Bitwarden's `2.<iv>|<ciphertext>|<mac>` (AES-256-CBC, HMAC-SHA256) under a 64-byte key. */
function sealed(bytes, key) {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), iv);
  const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return `2.${b64(iv)}|${b64(data)}|${b64(createHmac("sha256", key.subarray(32)).update(Buffer.concat([iv, data])).digest())}`;
}
const expand = (key, info) => createHmac("sha256", key).update(Buffer.concat([Buffer.from(info), Buffer.from([1])])).digest();

/** An account made as Bitwarden's own app makes one (its keys are made here, never sent in the clear), and its API key. */
async function register(port, email, password) {
  const kdfIterations = 600_000;
  const master = pbkdf2Sync(password, email, kdfIterations, 32, "sha256");
  const hash = b64(pbkdf2Sync(master, password, 1, 32, "sha256"));
  const user = randomBytes(64);
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "der" } });
  const key = sealed(user, Buffer.concat([expand(master, "enc"), expand(master, "mac")]));
  const body = { email, name: "Live test", masterPasswordHash: hash, masterPasswordHint: null, key, kdf: 0, kdfIterations, keys: { publicKey: b64(pair.publicKey), encryptedPrivateKey: sealed(pair.privateKey, user) } };
  // Its two steps, as the web app takes them: with no mail set up the server answers the first with the token itself.
  const verify = await ask(world.tls, port, "POST", "/identity/accounts/register/send-verification-email", { json: { email, name: "Live test" } });
  if (verify.status !== 200 || typeof verify.body !== "string") throw new Blocked(`Vaultwarden began no sign-up: ${verify.status} ${JSON.stringify(verify.body).slice(0, 300)}`);
  const made = await ask(world.tls, port, "POST", "/identity/accounts/register/finish", { json: { ...body, emailVerificationToken: verify.body } });
  if (made.status !== 200) throw new Blocked(`Vaultwarden took no new account: ${made.status} ${JSON.stringify(made.body).slice(0, 400)}`);
  // A sign-in names its client's version, or the server refuses it.
  const signed = await ask(world.tls, port, "POST", "/identity/connect/token", { client: BITWARDEN.install.version, form: { grant_type: "password", username: email, password: hash, scope: "api offline_access", client_id: "web", deviceType: "9", deviceIdentifier: randomUUID(), deviceName: "live" } });
  const token = signed.body?.access_token;
  if (!token) throw new Blocked(`Vaultwarden did not sign the new account in: ${signed.status} ${JSON.stringify(signed.body).slice(0, 400)}`);
  const profile = await ask(world.tls, port, "GET", "/api/accounts/profile", { token });
  const api = await ask(world.tls, port, "POST", "/api/accounts/api-key", { token, json: { masterPasswordHash: hash } });
  const secretOf = api.body?.apiKey ?? api.body?.ApiKey;
  if (!secretOf) throw new Blocked(`Vaultwarden gave no API key: ${api.status} ${JSON.stringify(api.body).slice(0, 300)}`);
  return { clientId: `user.${profile.body?.id ?? profile.body?.Id}`, clientSecret: secretOf };
}

/** RFC 6238's codes around now: the one a read a moment ago gave, and the one before. */
function totps(seed) {
  const bits = [...seed].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => Number.parseInt(b, 2)));
  return [0, -1, -2, -3].map((back) => {
    const at = Buffer.alloc(8);
    at.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + back));
    const mac = createHmac("sha1", key).update(at).digest();
    const from = mac[19] & 15;
    return String((mac.readUInt32BE(from) & 0x7fffffff) % 1_000_000).padStart(6, "0");
  });
}

/** The real server with one account and its items, made by the real `bw` in a folder of its own, as the member's app would. */
async function bitwardenServer(program) {
  const port = await freePort();
  const name = `pill-live-vw-${process.pid}`;
  const docker = (a, ms = 240_000) => runCommand("docker", a, { env: process.env, timeoutMs: ms });
  world.stops.push(() => docker(["rm", "-f", name], 30_000));
  const pulled = await docker(["pull", "-q", VAULTWARDEN]);
  if (pulled.code !== 0) throw new Blocked(`Vaultwarden's image: ${pulled.stderr.slice(-300)}`);
  note("bw.server_image", (await docker(["image", "inspect", "-f", "{{index .RepoDigests 0}}", VAULTWARDEN])).stdout.trim());
  const started = await docker(["run", "-d", "--name", name, "-p", `127.0.0.1:${port}:80`, "-v", `${world.tls.dir}:/tls:ro`, "-e", 'ROCKET_TLS={certs="/tls/server.pem",key="/tls/server.key"}', "-e", `DOMAIN=https://localhost:${port}`, "-e", "SIGNUPS_ALLOWED=true", "-e", "I_REALLY_WANT_VOLATILE_STORAGE=true", VAULTWARDEN]);
  if (started.code !== 0) throw new Blocked(`Vaultwarden did not start: ${started.stderr.slice(-400)}`);
  await until("the Vaultwarden server", async () => (await ask(world.tls, port, "GET", "/alive")).status === 200, 60_000).catch(async (e) => {
    const logs = await docker(["logs", "--tail", "25", name]);
    throw new Blocked(`the real Vaultwarden server did not start: ${e.message} ${`${logs.stdout}${logs.stderr}`.slice(-900)}`);
  });
  note("bw.server", (await ask(world.tls, port, "GET", "/api/version")).body);
  const bw = await program();
  const email = "live-test@example.com";
  const password = secret("bw master password", word("correct-horse"));
  const { clientId, clientSecret } = await register(port, email, password);
  secrets.set("bw client secret", clientSecret);
  const server = `https://${HOST}:${port}`;

  const value = secret("bw password", word("bw-pass"));
  const username = secret("bw username", word("bw-user"));
  const field = secret("bw field", word("bw-field"));
  const sharp = secret("bw sharp password", word("bw-sharp"));
  const seed = secret("bw totp seed", [...randomBytes(32)].map((b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[b & 31]).join(""));
  const own = join(world.sandbox.root, "member-bw");
  mkdirSync(own, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: own, BITWARDENCLI_APPDATA_DIR: own, NODE_EXTRA_CA_CERTS: world.tls.ca, BW_CLIENTID: clientId, BW_CLIENTSECRET: clientSecret, BW_PASSWORD: password, BW_NOINTERACTION: "true" };
  const cli = async (a, extra = {}) => {
    const r = await runCommand(bw, a, { env: { ...env, ...extra }, timeoutMs: 60_000 });
    if (r.code !== 0) throw new Blocked(`the real bw against the real server: bw ${a[0]}: ${clean((r.stderr || r.stdout).slice(-500))}`);
    return r.stdout.trim();
  };
  await cli(["config", "server", server]);
  await cli(["login", "--apikey"]);
  const session = { BW_SESSION: secret("bw seeding session", await cli(["unlock", "--passwordenv", "BW_PASSWORD", "--raw"])) };
  const item = (n, login, more = {}) => cli(["create", "item", Buffer.from(JSON.stringify({ organizationId: null, folderId: null, type: 1, name: n, notes: null, favorite: false, fields: [], reprompt: 0, login: { uris: [], username: null, password: null, totp: null, ...login }, ...more })).toString("base64")], session);
  const github = JSON.parse(await item("GitHub", { username, password: value, totp: seed }, { fields: [{ name: "API key", value: field, type: 1 }] }));
  const csharp = JSON.parse(await item("C# deploy key", { password: sharp }));
  return { bw, own, env, cli, session, server, email, password, clientId, clientSecret, value, username, field, sharp, seed, github, csharp };
}

async function bitwarden() {
  const { bw, own, cli, session, server, email, password, clientId, clientSecret, value, username, field, sharp, seed, github, csharp } = await bitwardenServer(async () => {
    await install("bitwarden");
    return installed("bw");
  });
  await must("integration.connect", { integration_id: "bitwarden", default_node: world.node });
  const p = await must("integration.profile_add", { integration_id: "bitwarden", name: "Work", slug: "work", account_label: email, node: world.node, fields: { server, client_id: clientId } });
  const profile = idOf(p);
  await must("integration.profile_secret_set", { integration_id: "bitwarden", profile_id: profile, secrets: { client_secret: clientSecret } });
  // Settings signs in by another way than a lease does: a profile of its own, signed in, checked and removed there.
  const settings = idOf(await must("integration.profile_add", { integration_id: "bitwarden", name: "Settings", slug: "settings", account_label: email, node: world.node, fields: { server, client_id: clientId } }));
  await must("integration.profile_secret_set", { integration_id: "bitwarden", profile_id: settings, secrets: { client_secret: clientSecret } });
  const signed = await world.member("integration.owner_step", { integration_id: "bitwarden", profile_id: settings, step: "login" });
  check("bw: Settings signs a profile in on a server of the member's own authority", signed.ok, signed.error);
  const checked = await world.member("integration.profile_test", { integration_id: "bitwarden", profile_id: settings });
  check("bw: Test connection passes once it is signed in", checked.ok, checked.error);
  await must("integration.profile_remove", { profile: settings });
  const folder = profileFolder("bitwarden", "work");
  const vault = {
    key: "bw",
    integration: "bitwarden",
    profile,
    item: "GitHub#password",
    value,
    credential: () => password,
    wrong: secret("bw wrong password", word("wrong-horse")),
    missing: "No such item#password",
    more: [
      ["GitHub#totp", () => totps(seed)],
      ["GitHub#username", username],
      ["GitHub#field:API key", field],
    ],
    refused: [["GitHub#totp code", github.id], ["GitHub #TOTP (30s)", github.id], ["GitHub#totp#", github.id], ["GitHub\uff03totp", github.id], ["GitHub#bogus", github.id]],
    folder,
    kept: ["bw client secret"],
    // `bw` itself says how its vault stands, from the profile's own folder.
    async locked(when) {
      const at = execFileSync("find", [folder(), "-name", "data.json"], { encoding: "utf8" }).split("\n").filter(Boolean)[0];
      const r = await runCommand(bw, ["status"], { env: { PATH: process.env.PATH, HOME: own, NODE_EXTRA_CA_CERTS: world.tls.ca, BITWARDENCLI_APPDATA_DIR: at ? dirname(at) : folder() }, timeoutMs: 30_000 });
      check(`bw: locked ${when}, as bw itself says`, /"status":"(locked|unauthenticated)"/.test(r.stdout), r.stdout || r.stderr);
    },
  };

  await exercise(vault);
  const one = await raise(vault, "C# deploy key", { ref: csharp.id });
  const o = await unlock(vault, one);
  const got = o.ok ? await approve(one) : {};
  check("bw: C# deploy key: a # in a name is only its name", got.spec?.lease_status === "active" && (await run(got.lease)).said?.stdout?.includes(md5(sharp)), JSON.stringify(got.spec ?? o.error));
  // Changed elsewhere since: the sync before a read finds it.
  const changed = secret("bw changed password", word("bw-changed"));
  await cli(["sync"], session);
  await cli(["edit", "item", github.id, Buffer.from(JSON.stringify({ ...github, login: { ...github.login, password: changed } })).toString("base64")], session);
  const late = await raise(vault, vault.item);
  if (check("bw: opened after a change elsewhere", (await unlock(vault, late)).ok)) {
    const fresh = await approve(late);
    check("bw: an item changed elsewhere is lent as it is now", (await run(fresh.lease)).said?.stdout?.includes(md5(changed)));
  }
  await removal(vault);
  await cli(["lock"], session).catch(() => null);
}

/** `--setup-only`: the server and the pinned `bw` alone, and each step the node takes, run by hand. */
async function bitwardenAlone() {
  const sandbox = createSandbox({ keep: args.includes("--keep") });
  Object.assign(world, { sandbox, tls: certificates(join(sandbox.root, "tls")) });
  const { bw, env, cli, session, server, password, value, seed, github, csharp, sharp } = await bitwardenServer(async () => {
    const on = `linux_${process.arch === "arm64" ? "arm64" : "x86_64"}`;
    const dir = join(sandbox.root, "bw-download");
    mkdirSync(dir);
    const bytes = Buffer.from(await (await fetch(BITWARDEN.install.download_urls[on])).arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== BITWARDEN.install.sha256[on]) throw new Blocked("the pinned bw's download is not the one its manifest names");
    writeFileSync(join(dir, "bw.zip"), bytes);
    execFileSync("python3", ["-I", "-m", "zipfile", "-e", join(dir, "bw.zip"), dir], { cwd: "/" });
    chmodSync(join(dir, "bw"), 0o755);
    return join(dir, "bw");
  });
  note("bw.version", await cli(["--version"]));
  const home = join(sandbox.root, "node-bw");
  mkdirSync(home);
  const { BW_PASSWORD: _, NODE_EXTRA_CA_CERTS: ca, ...bare } = env;
  const base = { ...bare, HOME: home, BITWARDENCLI_APPDATA_DIR: home };
  const step = async (a, extra = {}) => {
    const at = Date.now();
    const r = await runCommand(bw, a, { env: { ...base, NODE_EXTRA_CA_CERTS: ca, ...extra }, timeoutMs: 60_000 });
    time(`bw.${a[0]}`, Date.now() - at);
    return { ok: r.code === 0, out: r.stdout.trim(), said: r.stderr || r.stdout };
  };
  const works = async (name, a, extra) => {
    const r = await step(a, extra);
    check(`bw: ${name}`, r.ok, r.said);
    return r.out;
  };
  await works("config server", ["config", "server", server]);
  // Why the node names the member's own authority to it as NODE_EXTRA_CA_CERTS: SSL_CERT_FILE alone is not read.
  const plain = await runCommand(bw, ["login", "--apikey"], { env: { ...base, SSL_CERT_FILE: world.tls.bundle }, timeoutMs: 60_000 });
  note("bw.trust_as_installed", plain.code === 0 ? "trusts it by SSL_CERT_FILE" : `does not: ${plain.stderr.slice(-300)}`);
  if (plain.code !== 0) await works("login --apikey", ["login", "--apikey"]);
  const bad = await step(["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], { BW_PASSWORD: secret("bw wrong password", word("wrong-horse")) });
  check("bw: a wrong password opens nothing", !bad.ok, bad.said);
  const open = { BW_SESSION: secret("bw session", await works("unlock", ["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], { BW_PASSWORD: password })) };
  await works("sync", ["sync"], open);
  const read = async (id) => JSON.parse((await works("get item", ["get", "item", "--", id], open)) || "null")?.login?.password;
  check("bw: the item by name is the one made", (await read("GitHub")) === value);
  check("bw: an item with a # in its name", (await read(csharp.id)) === sharp);
  check("bw: its TOTP is RFC 6238's", totps(seed).includes(await works("get totp", ["get", "totp", "--", "GitHub"], open)));
  const changed = secret("bw changed password", word("bw-changed"));
  await cli(["edit", "item", github.id, Buffer.from(JSON.stringify({ ...github, login: { ...github.login, password: changed } })).toString("base64")], session);
  await works("sync", ["sync"], open);
  check("bw: a change made elsewhere is read after a sync", (await read(github.id)) === changed);
  await works("lock", ["lock"], open);
  const shut = await step(["get", "item", "--", "GitHub"], open);
  check("bw: a locked vault gives no item", !shut.ok && !shut.out.includes(changed), shut.said);
}

// ------------------------------------------------------------------ nothing left

/** Where any made-up secret but those named in `kept` is, in files under `dir` (as it is, in base64, or in hex), and how many files were read. */
function heldIn(dir, kept = []) {
  const found = [];
  let files = 0;
  const forms = [...secrets].filter(([name]) => !kept.includes(name)).flatMap(([name, value]) => [value, b64(value).replace(/=+$/, ""), Buffer.from(value).toString("hex")].map((form) => [name, Buffer.from(form)]));
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const bytes = readFileSync(path);
        files++;
        for (const [name, form] of forms) if (bytes.includes(form)) found.push(`${name} in ${path.slice(world.sandbox.root.length + 1)}`);
      }
    }
  };
  walk(dir);
  return { files, found: [...new Set(found)] };
}

/** How often each secret is in a live process's memory (needs root, or sudo): what a dropped value left behind. Said, not judged. */
function inMemory(pid) {
  const script = String.raw`
import sys
pid=int(sys.argv[1]); needles=[l.split("\t") for l in sys.stdin.read().splitlines()]
seen={}
with open(f"/proc/{pid}/maps") as maps, open(f"/proc/{pid}/mem","rb",0) as mem:
    for line in maps:
        span,perms=line.split()[:2]
        if "r" not in perms or "w" not in perms: continue
        a,b=(int(x,16) for x in span.split("-"))
        tail=b""
        while a<b:
            try: mem.seek(a); chunk=mem.read(min(8<<20,b-a))
            except (OSError,ValueError,OverflowError): break
            if not chunk: break
            data=tail+chunk
            for name,value in needles:
                n=data.count(value.encode())
                if n: seen[name]=seen.get(name,0)+n
            tail=data[-256:]; a+=len(chunk)
print(seen)`;
  const names = ["bw master password", "bao token", "bw password", "bao api_key", "bw changed password"].filter((n) => secrets.has(n));
  try {
    const [program, ...before] = process.getuid() === 0 ? ["python3"] : ["sudo", "-n", "python3"];
    return execFileSync(program, [...before, "-c", script, String(pid)], { input: names.map((n) => `${n}\t${secrets.get(n)}`).join("\n"), encoding: "utf8", timeout: 120_000, stdio: ["pipe", "pipe", "pipe"] }).trim();
  } catch (e) {
    return `not read: ${clean(String(e.stderr ?? e.message)).slice(0, 200)}`;
  }
}

async function leftovers() {
  await sleep(1_000);
  // The API key is the profile's own kept secret, not a vault's: its file goes with the profile, removed above.
  const held = [world.hub.data, world.sandbox.nodeData, world.sandbox.home, world.sandbox.tmp].flatMap((dir) => heldIn(dir).found);
  check("nothing of a vault is on disk: the hub's data (its databases too), the node's, its home and temporary files", held.length === 0, held.join("; "));
  const logs = clean(`${world.hub.proc.stdout}${world.hub.proc.stderr}${world.nodeProc.stdout}${world.nodeProc.stderr}`);
  check("nor in what the hub and the node logged", ![...secrets.keys()].some((name) => logs.includes(`<${name}>`)), [...secrets.keys()].filter((name) => logs.includes(`<${name}>`)).join(", "));
  const environs = [];
  for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)) {
    try {
      const fd = openSync(`/proc/${pid}/environ`, "r");
      const bytes = Buffer.alloc(1 << 20);
      const env = bytes.subarray(0, readSync(fd, bytes)).toString();
      for (const [name, value] of secrets) if (env.includes(value)) environs.push(`${name} in ${readFileSync(`/proc/${pid}/comm`, "utf8").trim()}`);
    } catch {}
  }
  check("nor in any process still running", environs.length === 0, environs.join("; "));
  note("memory.node", inMemory(world.nodeProc.pid));
  note("memory.hub", inMemory(world.hub.proc.pid));
}

// ------------------------------------------------------------------ main

async function main() {
  world.stops = [];
  let code = 0;
  try {
    const alone = args.includes("--setup-only");
    if (alone) await bitwardenAlone();
    else await setup();
    for (const [name, vault] of [["bao", openbao], ["bw", bitwarden]]) {
      if (alone || (only && only !== name)) continue;
      say(`== ${name}`);
      await vault();
    }
    if (!alone) await leftovers();
    code = report.checks.every((c) => c.ok) ? 0 : 1;
  } catch (e) {
    code = e instanceof Blocked ? 2 : 1;
    report.stopped = clean(String(e?.stack ?? e)).slice(0, 2_000);
    say(`STOPPED ${report.stopped}`);
    if (world.nodeProc) say(`node: ${clean(world.nodeProc.stderr.slice(-1_500))}`);
  } finally {
    for (const stop of world.stops.reverse()) await stop().catch(() => null);
    world.sock?.close();
    await world.agent?.stop().catch(() => null);
    await world.nodeProc?.stop(10_000).catch(() => null);
    await world.hub?.stop().catch(() => null);
    world.sandbox?.cleanup();
  }
  report.passed = report.checks.filter((c) => c.ok).length;
  report.failed = report.checks.filter((c) => !c.ok).map((c) => c.name);
  report.exit = code;
  const out = flag("--out");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, "");
    appendFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
  }
  console.log(`${args.includes("--setup-only") ? "the real Bitwarden alone, no Pill" : "vault leases, live"}: ${report.passed} of ${report.checks.length} checks passed; exit ${code}`);
  for (const [key, value] of Object.entries(report.timings)) console.log(`  ${key}: ${JSON.stringify(value)}`);
  for (const name of report.failed) console.log(`  FAILED ${name}`);
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());
