// The review hub's container (Dockerfile CMD): the seeded workspace's hub, in review mode, taking screens on
// 0.0.0.0:8080 (the Worker's port), with the stand-in node that tells each turn a reviewer starts
// (client/app/demo/run.mjs, in its container mode: no device of the owner's, no page of its own, no demo seats).
//
// From the Worker (src/index.ts), at start:
//   PILL_HUB_REVIEW_TOKEN     the reviewer link's token (a Worker secret): moved to <hub>/review-token (0600)
//                             and out of every program's environment before anything starts
//   PILL_HUB_REVIEW_MEMBER, PILL_HUB_REVIEW_DAYS, PILL_HUB_REVIEW_MAX_USES   the link's member, days and uses
//   REVIEW_HUB_URL            the hub's https address, which its pairing links name

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEMO_PORT, HUB_CLIENTS, hubEnv, reviewUrl, tokenOk, withoutPill } from "./settings.mjs";
// DEMO_PORT is passed only because run.mjs reads one: in its container mode nothing listens on it.

const DIR = process.env.PILL_REVIEW_DIR || "/data";
const RUN = process.env.PILL_REVIEW_RUN || "/opt/pill/client/app/demo/run.mjs";
const HUB = resolve(dirname(RUN), "../../../target/release/pill-hub");
const DATA = join(DIR, "hub");

const fail = (why) => {
  console.error(`review-hub: ${why}`);
  process.exit(2);
};
if (process.env.PILL_HUB_REVIEW_MODE !== "1") fail("PILL_HUB_REVIEW_MODE is not 1: this image runs a review hub only");
if (!existsSync(join(DIR, "seeded.json"))) fail(`${DIR} is not seeded (Dockerfile, seed stage)`);

let settings;
let url;
try {
  settings = hubEnv(process.env, { review: true });
  url = reviewUrl(process.env);
} catch (e) {
  fail(e.message);
}

// The token: to a file of its owner's alone, and out of this process's environment.
const tokenFile = join(DATA, "review-token");
const token = (process.env.PILL_HUB_REVIEW_TOKEN ?? "").trim();
delete process.env.PILL_HUB_REVIEW_TOKEN;
if (token) {
  if (!tokenOk(token)) fail("PILL_HUB_REVIEW_TOKEN is `pd_` and 32 to 128 letters or digits");
  rmSync(tokenFile, { force: true });
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
} else {
  console.error("review-hub: no PILL_HUB_REVIEW_TOKEN: the hub makes a token for this start alone, and the link changes at the next one. Set the Worker secret (README.md).");
}

const env = { ...withoutPill(process.env), PILL_DEMO_CONTAINER: "1", PILL_DEMO_HUB_ENV: JSON.stringify(settings), PILL_DEMO_HUB_CLIENTS: HUB_CLIENTS };
const demo = spawn(process.execPath, [RUN, "--realistic", "--dir", DIR, "--port", DEMO_PORT], { env, stdio: ["ignore", "pipe", "inherit"] });
let ready = false;
let partial = "";
demo.stdout.setEncoding("utf8");
demo.stdout.on("data", (text) => {
  process.stdout.write(text);
  if (ready) return;
  const lines = (partial + text).split("\n");
  partial = lines.pop();
  if (!lines.some((line) => line.startsWith("container: ready"))) return;
  ready = true;
  // The address its pairing links name: the Worker's, said once the hub takes commands.
  if (url) {
    const set = (() => {
      try {
        return JSON.parse(execFileSync(HUB, ["cmd", "workspace.set_connection", JSON.stringify({ custom: url }), "--data", DATA], { env: withoutPill(process.env) }).toString());
      } catch (e) {
        try {
          return JSON.parse(String(e.stdout));
        } catch {
          return { ok: false, error: String(e.message).slice(0, 300) };
        }
      }
    })();
    if (set.ok === false) console.error(`review-hub: the hub's address was not set: ${JSON.stringify(set).slice(0, 300)}`);
  }
  console.log(`review-hub: ready on ${HUB_CLIENTS}${url ? ` as ${url}` : ""} (the link: \`pill-hub review-link --data ${DATA}\` on this machine, or deploy/review-hub/pair-link.mjs)`);
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => demo.kill(signal));
demo.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
