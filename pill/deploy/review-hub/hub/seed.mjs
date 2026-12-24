// Seeds the review hub's workspace once, at image build (Dockerfile, `seed` stage): the demo
// (client/app/demo/run.mjs --realistic) starts a hub and a stand-in node in PILL_REVIEW_DIR, puts in the lean and
// realistic workspaces through the hub's own program, waits until every realistic thread has told its first
// turn, and stops. Not in review mode: the reviewer link and its member are made at the hub's first start in the
// container, with the token the Worker passes then.
//
//   node deploy/review-hub/hub/seed.mjs        (PILL_REVIEW_DIR, PILL_REVIEW_RUN as the Dockerfile sets them)

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEMO_PORT, hubEnv, withoutPill } from "./settings.mjs";

const DIR = process.env.PILL_REVIEW_DIR || "/data";
const RUN = process.env.PILL_REVIEW_RUN || "/opt/pill/client/app/demo/run.mjs";
const HUB = resolve(dirname(RUN), "../../../target/release/pill-hub");
const WITHIN_MS = Number(process.env.PILL_REVIEW_SEED_MS || 20 * 60_000);

if (existsSync(join(DIR, "seeded.json"))) {
  console.error(`seed: ${DIR} is seeded already`);
  process.exit(1);
}

const env = { ...withoutPill(process.env), PILL_DEMO_HUB_ENV: JSON.stringify(hubEnv(process.env, { review: false })), PILL_DEMO_HUB_CLIENTS: "127.0.0.1:0" };
const demo = spawn(process.execPath, [RUN, "--realistic", "--dir", DIR, "--port", DEMO_PORT], { env, stdio: ["ignore", "pipe", "pipe"] });
const refused = [];
let said = "";
const watch = (stream, out) => {
  let partial = "";
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    out.write(text);
    said = (said + text).slice(-20_000);
    const lines = (partial + text).split("\n");
    partial = lines.pop();
    // A command the seed sent and the hub refused is a seed that is not whole: the build fails.
    for (const line of lines) if (/^(rich|realistic) seed: \d+ commands refused/.test(line)) refused.push(line);
  });
};
watch(demo.stdout, process.stdout);
watch(demo.stderr, process.stderr);

const exited = new Promise((done) => demo.once("exit", (code, signal) => done({ code, signal })));
const settled = new Promise((done) => {
  const look = setInterval(() => said.includes("realistic: settled") && (clearInterval(look), done(true)), 250);
});
const outcome = await Promise.race([settled, exited.then((how) => ({ exited: how })), new Promise((done) => setTimeout(() => done("timeout"), WITHIN_MS))]);
if (outcome !== true) {
  demo.kill("SIGTERM");
  console.error(`seed: the demo did not settle: ${JSON.stringify(outcome)}`);
  process.exit(1);
}
if (refused.length) {
  demo.kill("SIGTERM");
  console.error(`seed: commands were refused:\n${refused.join("\n")}`);
  process.exit(1);
}

// The demo's own browser device (device.json): the owner's, made for its local page alone. Revoked and dropped,
// so no owner's token is kept in the image.
const cli = (...args) => JSON.parse(execFileSync(HUB, [...args, "--data", join(DIR, "hub")], { env: withoutPill(process.env) }).toString());
const deviceFile = join(DIR, "device.json");
if (existsSync(deviceFile)) {
  const { device } = JSON.parse(readFileSync(deviceFile, "utf8"));
  const revoked = cli("cmd", "device.revoke", JSON.stringify({ device }));
  if (!revoked.ok) {
    console.error(`seed: the demo's own device was not revoked: ${JSON.stringify(revoked)}`);
    process.exit(1);
  }
  rmSync(deviceFile);
}
const count = (kind) => cli("get", "rows", JSON.stringify({ kind })).result.length;
const counts = Object.fromEntries(["project", "thread", "outcome", "ask", "notice", "deliverable", "member"].map((k) => [k, count(k)]));

demo.kill("SIGTERM");
await exited;
// What a start writes again: never kept from the build.
for (const f of ["hub.log", "node.log", "hub/clients.addr", "hub/nodes.addr", "hub/hooks.addr", "hub/hub.sock"]) rmSync(join(DIR, f), { force: true });
console.log(`seed: ready ${JSON.stringify(counts)}`);
if (counts.project < 10 || counts.thread < 40 || counts.ask < 5) {
  console.error("seed: the workspace is thinner than the realistic seed makes it");
  process.exit(1);
}
