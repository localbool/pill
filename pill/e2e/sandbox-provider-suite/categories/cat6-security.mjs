// Category 6: security and isolation.
//   --isolated: no account environment, no credential file, not the
//     provider's key, inside the sandbox (with a non-isolated sandbox as the
//     positive control where the provider gives one its account's env);
//   closed inbound: on a sandbox made with the plugin's most closed
//     `--inbound`, an unauthenticated HTTP and WebSocket probe from outside
//     is refused while the hub's authenticated endpoint answers;
//   --public (opt-in, --public on the suite's command line): a keyless
//     preview URL, and inbound_closed on a closed sandbox;
//   forced errors redacted: failing calls print no secret, the private URL
//     is never on stderr, and nothing the suite wrote holds one.

import { HEALTH_PATH, httpGet, openWs, startProbe, urlAt } from "../lib/probe.mjs";
import { skip } from "../lib/scorecard.mjs";
import { sleep } from "../../lib/proc.mjs";
import { box, drop, needCap, needCreate, needLifecycle } from "./common.mjs";
import { probePort } from "./cat3-thread-lifecycle.mjs";

export const id = 6;

const SUSPICIOUS = /(^|_)(TOKEN|SECRET|API_?KEY|ACCESS_?KEY|CREDENTIALS?|PASSWORD|PRIVATE_?KEY|AUTH)($|_)/i;
const BENIGN = /^(PILL_E2E_RUN|MOCK_SANDBOX_ID)$/;
const CRED_FILES = [".mock/credentials", ".aws/credentials", ".config/gcloud/credentials.db", ".docker/config.json", ".netrc", ".git-credentials", ".config/gh/hosts.yml", ".modal.toml", ".e2b/config.json"];

async function inspect(p, sid) {
  const script = `echo @@NAMES@@; env | cut -d= -f1 | sort; echo @@FILES@@; for f in ${CRED_FILES.map((f) => `"$HOME/${f}"`).join(" ")}; do [ -e "$f" ] && echo "$f"; done; echo @@ENV@@; env`;
  const r = await p.call(["exec", "--", sid, "sh", "-c", script], { timeoutMs: 60_000 });
  if (r.code !== 0 || !r.stdout.includes("@@ENV@@")) throw new Error(`looking inside the sandbox: exit ${r.code}`);
  const section = (from, to) => {
    const a = r.stdout.indexOf(`${from}\n`) + from.length + 1;
    const b = to ? r.stdout.indexOf(`${to}\n`, a) : r.stdout.length;
    return r.stdout.slice(a, b < 0 ? r.stdout.length : b);
  };
  const lines = (t) => t.split("\n").map((l) => l.trim()).filter(Boolean);
  return { names: lines(section("@@NAMES@@", "@@FILES@@")), files: lines(section("@@FILES@@", "@@ENV@@")), full: section("@@ENV@@", null) };
}

export async function run(ctx, cat) {
  const p = ctx.plugin;
  const created = [];
  const make = async (name, extra) => {
    const b = await box(ctx, name, extra);
    created.push(b.id);
    return b.id;
  };
  const closedArgs = () => {
    const mode = p.capabilities().closed_inbound;
    return mode ? ["--inbound", mode] : [];
  };
  try {
    await cat.check("isolated-no-account-env", async () => {
      needLifecycle(ctx);
      needCreate(ctx, "isolated");
      const iso = await make("c6-isolated", ["--isolated", ...closedArgs()]);
      const seen = await inspect(p, iso);
      const bad = [];
      if (ctx.credential && seen.full.includes(ctx.credential)) bad.push("the provider's credential is in the sandbox's environment");
      if (seen.names.includes("PILL_SANDBOX_CREDENTIAL")) bad.push("PILL_SANDBOX_CREDENTIAL is set inside");
      const sus = seen.names.filter((n) => SUSPICIOUS.test(n) && !BENIGN.test(n));
      if (sus.length) bad.push(`credential-like variables: ${sus.join(", ")}`);
      if (seen.files.length) bad.push(`credential files: ${seen.files.map((f) => f.replace(/^.*?\/(\.[^/]+)/, "~/$1")).join(", ")}`);
      // The positive control: does the provider give a sandbox it trusts its account's env? Then the probe sees it there.
      let control = "";
      const open = await make("c6-trusted", []);
      const trusted = await inspect(p, open);
      const trustedSus = trusted.names.filter((n) => SUSPICIOUS.test(n) && !BENIGN.test(n));
      if (trustedSus.length || trusted.files.length) control = `; control: a non-isolated sandbox carries ${[...trustedSus, ...trusted.files.map((f) => f.split("/").pop())].join(", ")}, the isolated one none`;
      else control = "; control: the provider gives no account env even without --isolated";
      if (bad.length) throw new Error(bad.join("; "));
      return `--isolated: ${seen.names.length} variables, none credential-like; no credential file; not the provider's key${control}`;
    });

    let closed = null;
    let probe = null;
    let ep = null;
    await cat.check("closed-inbound-refuses-outside", async () => {
      needLifecycle(ctx);
      needCap(ctx, "endpoint");
      const mode = p.capabilities().closed_inbound;
      closed = await make("c6-closed", mode ? ["--inbound", mode] : []);
      const port = await probePort(ctx);
      try {
        probe = await startProbe(p, closed, port, { stateDir: ctx.stateDir });
      } catch (e) {
        if (e.noRuntime) skip("sandbox_has_no_probe_runtime", e.message);
        throw e;
      }
      ep = await p.ok(["endpoint", "--", closed, "--port", String(port)]);
      ctx.secrets.addEndpoint(ep);
      let authed = null;
      for (let i = 0; i < 20 && authed?.status !== 200; i++) {
        authed = await httpGet(urlAt(ep.url, HEALTH_PATH), ep.headers ?? {});
        if (authed.status !== 200) await sleep(1000);
      }
      if (authed.status !== 200) throw new Error(`the authenticated endpoint does not answer: ${authed.status} ${authed.error ?? ""}`);
      const u = new URL(ep.url);
      const bare = `${u.protocol}//${u.host}`;
      const http = await httpGet(`${bare}${HEALTH_PATH}`);
      if (http.status === 200 && http.body.includes(probe.marker)) throw new Error("an unauthenticated GET from outside reached the sandbox's server");
      let ws = "refused";
      try {
        const sock = await openWs(`${bare}/ws`, {});
        sock.close();
        ws = "OPENED";
      } catch (e) {
        ws = `refused (${e.status ? `HTTP ${e.status}` : e.message})`;
      }
      if (ws === "OPENED") throw new Error("an unauthenticated WebSocket from outside was upgraded");
      return `${mode ? `--inbound ${mode}` : "the provider's default inbound"}: outside GET → ${http.status || http.error}, outside WebSocket → ${ws}; the authenticated endpoint → 200`;
    });

    await cat.check("public-preview-opt-in", async () => {
      if (!ctx.opts.public && !ctx.mock) skip("opt_in", "a --public preview URL is checked only with --public (it opens the sandbox to anyone holding the URL)");
      needLifecycle(ctx);
      needCap(ctx, "endpoint");
      const said = [];
      if (closed && p.capabilities().closed_inbound) {
        const r = await p.call(["endpoint", "--", closed, "--port", "8080", "--public"]);
        if (r.code === 0) {
          ctx.secrets.addEndpoint(r.json);
          if (r.json?.public === true) throw new Error("a --public URL was given for a sandbox made with the most closed inbound");
        }
        said.push(`closed sandbox --public → ${p.errorCode(r) ?? (r.json?.public === false ? "a private URL" : `exit ${r.code}`)}`);
      }
      // The provider's default inbound: its own words for "open" are its own (boat.dev's `open` is not another's).
      const openBox = await make("c6-public", []);
      const port = await probePort(ctx);
      let pr;
      try {
        pr = await startProbe(p, openBox, port, { stateDir: ctx.stateDir });
      } catch (e) {
        if (e.noRuntime) skip("sandbox_has_no_probe_runtime", e.message);
        throw e;
      }
      const pubR = await p.call(["endpoint", "--", openBox, "--port", String(port), "--public"]);
      if (p.errorCode(pubR) === "inbound_closed") skip("not_supported_by_provider", "the provider's default inbound is closed: it gives no --public URL without an inbound mode of its own");
      if (pubR.code !== 0 || !pubR.json || pubR.json.error) throw new Error(`endpoint --public: ${p.why(["endpoint"], pubR)}`);
      const pub = pubR.json;
      if (pub.public !== true) throw new Error(`--public answered public: ${pub.public}`);
      let r = null;
      for (let i = 0; i < 20 && r?.status !== 200; i++) {
        r = await httpGet(urlAt(pub.url, HEALTH_PATH));
        if (r.status !== 200) await sleep(1000);
      }
      if (r.status !== 200 || !r.body.includes(pr.marker)) throw new Error(`the public URL does not answer without a key: ${r.status}`);
      said.push("--public → public: true, answers with no key");
      return said.join("; ");
    });

    await cat.check("forced-error-redaction", async () => {
      const leaksBefore = p.stats.leaks.length;
      const calls = [
        ["status", "--", `${ctx.prefix}-missing`],
        ["exec", "--", `${ctx.prefix}-missing`, "true"],
        ["destroy", "--", "-bad id"],
      ];
      // A create missing --thread must be refused; a static run asks nothing that could make (and bill) a sandbox.
      if (ctx.mode !== "static") calls.push(["create", "--image", ctx.opts.image]);
      if (p.capabilities().endpoint) calls.push(["endpoint", "--", `${ctx.prefix}-missing`, "--port", "0"]);
      if (p.capabilities().resume) calls.push(["resume", "--", `${ctx.prefix}-missing`]);
      const shown = [];
      for (const a of calls) {
        // Ids that are not there (or refused as ids): safe to send even in a static run.
        const r = await p.call(a, { probe: true });
        if (r.code === 0 && a[0] === "create" && r.json?.id) await drop(ctx, r.json.id);
        shown.push(`${a[0]} → ${p.errorCode(r) ?? `exit ${r.code}`}`);
      }
      if (p.stats.leaks.length > leaksBefore) throw new Error(`a forced error printed a secret: ${p.stats.leaks.slice(leaksBefore).map((l) => `${l.command} (${l.where})`).join(", ")}`);
      // The private URL is a secret: on stdout in the answer, never on stderr.
      if (ep) {
        const r = await p.call(["endpoint", "--", closed, "--port", String(ep.port)]);
        if (ctx.secrets.leaksAny(r.stderr)) throw new Error("the private endpoint URL (or its key) was written to stderr");
      }
      if (p.stats.leaks.length) throw new Error(`${p.stats.leaks.length} call(s) in the run printed a secret back`);
      return `${shown.join("; ")}: no secret in any stdout/stderr; the endpoint's key never on stderr`;
    });
  } finally {
    for (const sid of created) await drop(ctx, sid);
  }
}
