// The workspace for looking at the rebuilt setup guide: made empty, as Pill is first opened, with no harness added and no
// account. The app is a review build (`VITE_PILL_REVIEW=on npm run build`); its sample sign-in and phone are in the
// guide's own Review menu.
//
//   PILL_DEMO_HUB_ENV='{"PILL_HUB_FEATURES":"redpill,onboarding_flow"}' node demo/run.mjs --bare --port 8797 --dir /tmp/onb
//   node demo/onboarding-review.mjs --dir /tmp/onb          (once it says "app: http…")

import { join, resolve } from "node:path";
import { cmd, rows } from "../test/deliverables-seed.mjs";

const i = process.argv.indexOf("--dir");
const hub = join(resolve(i > 0 ? process.argv[i + 1] : "/tmp/onb"), "hub");
for (const a of rows(hub, "account")) cmd(hub, "account.remove", { account: a.name });
for (const h of rows(hub, "harness").filter((x) => x.state !== "available")) cmd(hub, "harness.remove", { harness: h.name });
console.log(JSON.stringify({ accounts: rows(hub, "account").length, harnesses: rows(hub, "harness").filter((x) => x.state !== "available").length }));
