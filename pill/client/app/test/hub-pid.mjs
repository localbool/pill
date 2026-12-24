// The demo's hub process, found by the data it runs on, for the tests that pause it (`SIGSTOP`) to hold every answer:
// only that demo's `pill-hub run`, never another hub on the same machine (a parallel test's, a developer's own).

import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The pid of the `pill-hub run` whose `PILL_HUB_DATA` is `hub` (Linux, as the tests run: read from `/proc`). Paused
 * (`SIGSTOP`), every command the page sends waits on the line, drawn ahead of the hub, as when the line is down.
 */
export function hubPid(hub) {
  let procs;
  try {
    procs = readdirSync("/proc");
  } catch {
    throw new Error("pausing the demo's hub needs Linux's /proc (where these tests run, on Boat): run this test there");
  }
  for (const d of procs) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const argv = readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0");
      if (!argv[0]?.endsWith("pill-hub") || argv[1] !== "run") continue;
      if (readFileSync(`/proc/${d}/environ`, "utf8").split("\0").some((v) => v.startsWith("PILL_HUB_DATA=") && resolve(v.slice(14)) === resolve(hub))) return Number(d);
    } catch {
      // Gone, or not ours to read.
    }
  }
  throw new Error(`no hub running on ${hub}`);
}
