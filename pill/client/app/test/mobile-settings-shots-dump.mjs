#!/usr/bin/env node
// Prints the key shots of mobile-settings-live.test.mjs (their @1x JPEGs, each kept at quality 60, 45 and 30) as one
// base64 bundle on stdout, for the Step 3 visual audit to read out of a sandbox job's kept output (#19458): a job's
// sandbox is gone once it ends, and its newest 512 KiB of output is what stays. Each shot is
// `===SHOT_BEGIN:<name>.jpg===`, its base64 on one line, `===SHOT_END:<name>.jpg===`. Every shot starts at quality 60;
// while the bundle is over its budget (440 KiB of base64 by default, PILL_MSS_BUNDLE_KIB), the largest shot steps down a
// quality. Run it last in the job, so the bundle is the end of the output.
//
//   node test/mobile-settings-shots-dump.mjs [dir]    (dir: PILL_MSS_SHOTS, default /tmp/mss-shots)

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.argv[2] || process.env.PILL_MSS_SHOTS || "/tmp/mss-shots", "jpg");
const budget = Number(process.env.PILL_MSS_BUNDLE_KIB || 440) * 1024;
const QUALITIES = [60, 45, 30];
const b64 = (n) => Math.ceil(n / 3) * 4;

if (!existsSync(dir)) {
  console.log(`shots bundle: no ${dir}`);
  process.exit(0);
}
const files = readdirSync(dir);
const names = [...new Set(files.map((f) => f.replace(/\.q\d+\.jpg$/, "")))].sort();
const size = (name, q) => (files.includes(`${name}.q${q}.jpg`) ? readFileSync(join(dir, `${name}.q${q}.jpg`)).length : Infinity);
const at = new Map(names.map((n) => [n, 0]));
const total = () => names.reduce((t, n) => t + b64(size(n, QUALITIES[at.get(n)])), 0);
while (total() > budget) {
  const can = names.filter((n) => at.get(n) < QUALITIES.length - 1);
  if (!can.length) break;
  const big = can.reduce((a, b) => (size(a, QUALITIES[at.get(a)]) >= size(b, QUALITIES[at.get(b)]) ? a : b));
  at.set(big, at.get(big) + 1);
}
// Over budget at the lowest quality: the smallest shots first, until the next would not fit.
let used = 0;
const kept = [];
for (const n of [...names].sort((a, b) => size(a, QUALITIES[at.get(a)]) - size(b, QUALITIES[at.get(b)]))) {
  const s = b64(size(n, QUALITIES[at.get(n)]));
  if (used + s > budget) continue;
  used += s;
  kept.push(n);
}
const left = names.filter((n) => !kept.includes(n));
console.log(`shots bundle: ${kept.length}/${names.length} shots, ${(used / 1024).toFixed(0)} KiB of base64 (budget ${budget / 1024} KiB)${left.length ? `; left out: ${left.join(", ")}` : ""}`);
console.log(`shots bundle quality: ${names.filter((n) => kept.includes(n)).map((n) => `${n}=q${QUALITIES[at.get(n)]}`).join(" ")}`);
for (const n of names.filter((x) => kept.includes(x))) {
  const data = readFileSync(join(dir, `${n}.q${QUALITIES[at.get(n)]}.jpg`)).toString("base64");
  process.stdout.write(`===SHOT_BEGIN:${n}.jpg===\n${data}\n===SHOT_END:${n}.jpg===\n`);
}
process.exit(0);
