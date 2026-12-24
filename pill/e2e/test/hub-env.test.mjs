// A throwaway hub (and the bundled node it starts) never registers launchd
// coalition workers in the person's own gui domain or probes macOS privacy
// grants: many isolated runs at once wedged sandboxd, and with it every file
// read on the Mac. A test may still opt in through extraEnv.

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ISOLATED_MAC_ENV, PILL_ROOT, hubEnvVars, missingBinariesHint } from "../lib/hub.mjs";
import { builtInHelpers } from "../lib/integration-matrix/probes.mjs";
import { HUB, PILL_NODE, STAND_IN, missing } from "../../client/app/test/integrations-live-node.mjs";

const base = { bins: { hub: "/bin/pill-hub", node: "/bin/pill-node" }, data: "/tmp/hub", enginePort: 1, modelsPort: 2 };

test("hub env: the coalition pool and the privacy probe are off by default", () => {
  assert.deepEqual({ ...ISOLATED_MAC_ENV }, { PILL_MACOS_COALITION_POOL: "0", PILL_OS_PERMISSIONS_PROBE: "0" });
  assert.ok(Object.isFrozen(ISOLATED_MAC_ENV));
  for (const bundledNode of [false, true]) {
    const env = hubEnvVars({ ...base, bundledNode });
    assert.equal(env.PILL_MACOS_COALITION_POOL, "0");
    assert.equal(env.PILL_OS_PERMISSIONS_PROBE, "0");
  }
  const env = hubEnvVars({ ...base, bundledNode: true });
  assert.equal(env.PILL_HUB_LOCAL_NODE, "/bin/pill-node");
  assert.equal(env.PILL_HUB_DATA, "/tmp/hub");
  assert.equal(env.PILL_ENGINE_PORT, "1");
  assert.equal(env.PILL_HUB_MODELS_LISTEN, "127.0.0.1:2");
  assert.equal(env.PILL_HUB_GATEWAY, "off");
  assert.equal(env.PILL_HUB_INTEGRATION_RECONCILE, "off");
});

test("hub env: a test opts in through extraEnv, which goes last", () => {
  const env = hubEnvVars({ ...base, extraEnv: { PILL_MACOS_COALITION_POOL: "2", PILL_OS_PERMISSIONS_PROBE: "1", PILL_HUB_RELEASE_CHECK_MS: "5", PILL_HUB_INTEGRATION_RECONCILE: "on" } });
  assert.equal(env.PILL_MACOS_COALITION_POOL, "2");
  assert.equal(env.PILL_OS_PERMISSIONS_PROBE, "1");
  assert.equal(env.PILL_HUB_RELEASE_CHECK_MS, "5");
  assert.equal(env.PILL_HUB_INTEGRATION_RECONCILE, "on");
});

/** The build calls a hint gives, in order. */
const buildsOf = (hint) => hint.replace(/^.* with: /, "").replace(/ \(or pass --bin-dir\)$/, "").split(" && ");
const CARGO = "env -u CARGO_TARGET_DIR cargo build --release";
const NODE_BUILD = `${CARGO} --manifest-path crates/node/Cargo.toml --bin pill-node --target-dir target`;
const none = { dir: "/r", hub: null, node: null, standIn: null };

test("the missing-binaries hint builds pill-node from its own workspace, into the folder looked in", () => {
  const hint = missingBinariesHint(none);
  assert.match(hint, /^pill-hub, stand_in_node or pill-node not found in \/r; from pill\/, build into target\/release with: /);
  assert.deepEqual(buildsOf(hint), [`${CARGO} -p pill-hub`, NODE_BUILD, `${CARGO} -p pill-sync --example stand_in_node`]);
  // Run from pill/: pill-node is no member of its workspace, so `-p pill-node` there builds nothing.
  assert.ok(existsSync(join(PILL_ROOT, "crates/node/Cargo.toml")));
  assert.doesNotMatch(readFileSync(join(PILL_ROOT, "Cargo.toml"), "utf8"), /"crates\/node"/);
  assert.equal(missingBinariesHint({ ...none, hub: "/r/pill-hub", node: "/r/pill-node" }), null);
  assert.equal(missingBinariesHint({ ...none, hub: "/r/pill-hub", standIn: "/r/stand_in_node" }), null);
});

test("the missing-binaries hint: a run on the real node names it and its helpers, never the stand-in", () => {
  const opts = { helpers: new Set(["pill-a", "pill-b"]), realNode: true };
  const hint = missingBinariesHint(none, opts);
  assert.match(hint, /^pill-hub, pill-node not found in \/r; /);
  assert.deepEqual(buildsOf(hint), [`${CARGO} -p pill-hub --bin pill-hub -p pill-plugin --bin pill-a --bin pill-b`, NODE_BUILD]);
  // A stand-in is no node for it.
  assert.match(missingBinariesHint({ ...none, hub: "/r/pill-hub", standIn: "/r/stand_in_node" }, opts), /^pill-node not found in \/r; /);
  assert.equal(missingBinariesHint({ ...none, hub: "/r/pill-hub", node: "/r/pill-node" }, opts), null);
});

test("Tier 1 without its programs stops with the build of the hub, the node and every built-in helper", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-bins-"));
  try {
    const r = spawnSync(process.execPath, [join(PILL_ROOT, "e2e/integration-connect-matrix.mjs"), "--only", "github", "--os", "linux", "--bin-dir", dir], { encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.includes(missingBinariesHint({ ...none, dir }, { helpers: builtInHelpers(), realNode: true })), r.stderr);
    for (const helper of builtInHelpers()) assert.ok(r.stderr.includes(` --bin ${helper}`), helper);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Here, not beside it: the web app's browser-free CI step leaves out whatever imports the live node's file.
test("the live sign-in tests' skip gives the same build, for the three programs where they look", () => {
  const env = { CHROME: "/chrome" };
  assert.equal(missing({}, () => true), "CHROME is not set");
  assert.equal(missing(env, () => true), "");
  for (const gone of [HUB, PILL_NODE, STAND_IN]) assert.match(missing(env, (p) => p !== gone), /^no release pill-hub, pill-node and stand-in node \(from pill\/: /, gone);
  const build = /\(from pill\/: (.*)\)$/.exec(missing(env, () => false))[1];
  assert.deepEqual(build.split(" && "), buildsOf(missingBinariesHint(none)));
  assert.deepEqual([HUB, PILL_NODE, STAND_IN], ["pill-hub", "pill-node", "examples/stand_in_node"].map((p) => join(PILL_ROOT, "target/release", p)));
});
