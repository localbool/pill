// Memory of a browser's whole process tree (browser, GPU, network, renderer / WebContent processes), Linux only:
// sums PSS (proportional set size, so shared pages are not counted twice) from /proc/<pid>/smaps_rollup, falling back
// to RSS. A sampler keeps the peak between `mark()` calls.
import { readdirSync, readFileSync } from "node:fs";

function children() {
  const map = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!map.has(ppid)) map.set(ppid, []);
      map.get(ppid).push(Number(d));
    } catch {}
  }
  return map;
}

function pssKb(pid) {
  try {
    const m = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+) kB/m);
    if (m) return Number(m[1]);
  } catch {}
  try {
    const m = readFileSync(`/proc/${pid}/status`, "utf8").match(/^VmRSS:\s+(\d+) kB/m);
    return m ? Number(m[1]) : 0;
  } catch { return 0; }
}

export function treeMemMB(rootPid) {
  const kids = children();
  let total = 0;
  const stack = [rootPid];
  while (stack.length) {
    const p = stack.pop();
    total += pssKb(p);
    for (const c of kids.get(p) || []) stack.push(c);
  }
  return total / 1024;
}

export function sampler(rootPid, everyMs = 100) {
  let peak = 0, last = 0;
  const tick = () => { last = treeMemMB(rootPid); if (last > peak) peak = last; };
  tick();
  const t = setInterval(tick, everyMs);
  return {
    now: () => { tick(); return last; },
    /** peak since the previous mark, then resets the peak to the current value */
    mark: () => { tick(); const p = peak; peak = last; return p; },
    stop: () => clearInterval(t),
  };
}
