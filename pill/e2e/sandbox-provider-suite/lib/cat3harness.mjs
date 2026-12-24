// Category 3's hub-thread harness, made ready before the test hub starts.
//
// `--cat3-harness scripted` (the default with the bundled mock; a `--plugin`
// run defaults to `off`) runs the thread's turns on the
// scripted ACP agent (`harness/scripted-acp.mjs`): no model, no spend, the
// same answer every time. The hub makes the thread's sandbox itself, so the
// agent has to be in the provider's base already: the bundled mock copies
// `box_skel` into every new sandbox's HOME, and the agent sits there as
// `~/.local/bin/devin`, the program a native ACP harness (Devin, `devin
// acp`) is found as. A real provider's base has no such program, so the
// scripted checks are the mock's (`scripted_harness_mock_only` elsewhere;
// use `--cat3-harness live` against a real provider).
//
// The hub dials a thread's sandbox at an `https://` endpoint alone, and the
// mock's edge is loopback: with the mock, the run's own test CA
// (`lib/testtls.mjs`) signs the edge's certificate, the mock serves TLS
// (`endpoint_tls`), and the test hub alone trusts the CA (SSL_CERT_FILE).
//
// `--cat3-harness live --cat3-live-harness <name>` runs the same checks on a
// real harness instead (it spends that harness's model tokens), told in
// plain words what each marker asks; `off` skips them (`needs_live_harness`).

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SUITE_ROOT } from "./runenv.mjs";
import { makeTestTls } from "./testtls.mjs";
import { realGit, writeGitWrapper } from "./gitserver.mjs";

export const SCRIPTED_ACP = resolve(SUITE_ROOT, "harness", "scripted-acp.mjs");
/** The native ACP harness the scripted agent stands in for: found at ~/.local/bin/devin, run as `devin acp`. */
export const SCRIPTED_HARNESS = "devin";

/** The variable that may hold a live harness's `harness.add` settings, as JSON (never a command line). */
export const LIVE_SETTINGS_ENV = "PILL_E2E_CAT3_LIVE_SETTINGS";

/** A workspace no sandbox user can make (mkdir under /proc fails): the hub falls back to `$HOME/workspace`. */
export const NO_WORKSPACE = "/proc/pill-e2e-no-workspace";

const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/** The sandbox base's HOME: the scripted agent as `.local/bin/<harness>`, run by this machine's node. */
export function writeBoxSkel(dir, { node = process.execPath, script = SCRIPTED_ACP, harness = SCRIPTED_HARNESS } = {}) {
  const bin = join(dir, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const program = join(bin, harness);
  writeFileSync(program, `#!/bin/sh\n# pill-e2e: the scripted ACP agent standing in for ${harness} (no model, no spend)\nexec ${shq(node)} ${shq(script)} "$@"\n`);
  chmodSync(program, 0o755);
  return program;
}

/**
 * What category 3's hub thread runs on, made before the hub starts (it reads
 * SSL_CERT_FILE once). Never throws: what cannot be made is a `why` the
 * checks skip with.
 */
export function prepareCat3Harness(ctx) {
  const { opts } = ctx;
  const out = { mode: opts.cat3Harness ?? "scripted", harness: null, tls: null, faults: {}, hubEnv: {}, git: null, why: null };
  if (!opts.scenarios.includes(3) || out.mode === "off") {
    out.mode = "off";
    out.why = { reason: "needs_live_harness", detail: "--cat3-harness off: the hub thread's mid-turn steer, Pill MCP round trip and branch_push are not run" };
    return out;
  }
  if (out.mode === "scripted" && !ctx.mock) {
    out.why = { reason: "scripted_harness_mock_only", detail: "the scripted ACP agent rides in the bundled mock's base; a real provider's base has no such program for the hub's own thread sandbox: pass --cat3-harness live --cat3-live-harness <name>" };
    return out;
  }
  out.harness = out.mode === "scripted" ? SCRIPTED_HARNESS : opts.cat3LiveHarness;
  if (out.mode === "live" && ctx.env?.[LIVE_SETTINGS_ENV]) {
    // The live harness's settings (`harness.add` settings: how it reaches its model through Pill), from a
    // variable, never the command line; each value is a secret to the run's box.
    try {
      out.liveSettings = JSON.parse(ctx.env[LIVE_SETTINGS_ENV]);
      if (!out.liveSettings || typeof out.liveSettings !== "object" || Array.isArray(out.liveSettings)) throw new Error("not an object");
      for (const v of Object.values(out.liveSettings)) if (typeof v === "string" && v.length >= 8 && !/^\{[a-z_]+\}/.test(v)) ctx.secrets.add(v);
    } catch (e) {
      out.why = { reason: "live_harness_settings_unreadable", detail: `${LIVE_SETTINGS_ENV} is a JSON object of harness settings (${e.message})` };
      return out;
    }
  }
  // The run's test CA: the mock's TLS edge (the hub dials a thread's sandbox at https:// alone) and the run's
  // forge (the hub clones and pushes a project's repository at https:// alone), live or not.
  try {
    out.tls = makeTestTls(ctx.run.dir("tmp", "test-tls"), { env: ctx.run.env(), quiet: true });
  } catch (e) {
    out.why = { reason: e.noOpenssl ? "needs_openssl" : "test_tls_failed", detail: `category 3's hub thread needs the run's test CA: ${e.message}` };
    return out;
  }
  if (out.tls.note) ctx.card?.notes.push(out.tls.note);
  out.hubEnv.SSL_CERT_FILE = out.tls.bundle;
  // The hub runs git with a cleared environment but its own PATH: a git first on it that trusts the CA.
  const wrapDir = ctx.run.dir("tmp", "hub-git-bin");
  out.git = realGit({ not: [wrapDir] });
  if (out.git) {
    writeGitWrapper(wrapDir, { git: out.git.git, ca: out.tls.ca, bundle: out.tls.bundle });
    out.hubEnv.PATH = `${wrapDir}:${ctx.run.env().PATH ?? ""}`;
  }
  if (ctx.mock) {
    out.faults.endpoint_tls = { cert: out.tls.cert, key: out.tls.key };
    // The mock's sandboxes share this machine: a thread's workspace goes in its own HOME (the hub's
    // fallback when its workspace folder cannot be made), never a shared /workspace.
    out.hubEnv.PILL_HUB_SANDBOX_WORKSPACE = NO_WORKSPACE;
  }
  if (out.mode === "scripted") out.faults.box_skel = (() => {
    const dir = ctx.run.dir("tmp", "box-skel");
    writeBoxSkel(dir);
    return dir;
  })();
  return out;
}
