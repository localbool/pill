// What a live reply costs to draw, before and after a stylesheet change: for each build of the app given and each
// window, a long reply streamed by the stand-in node (demo/seed.mjs `STREAM_ASK`, 12 characters every 60 ms) into a
// thread held open at its end, and two 3 s windows read once the reply has ~7.5k and ~11k characters: Blink's style
// recalc and layout time and count over the window (CDP Performance.getMetrics), the frames drawn (requestAnimationFrame),
// and the reply's length. Not a test (wiki waves/active #42014, the `:has()` streaming stall).
//
// CHROME=… node test/css-has-stream-bench.mjs <out.json> <name>=<dist folder> [<name>=<dist folder> …]

import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const [outPath, ...builds] = process.argv.slice(2);
if (!outPath || !builds.length) throw new Error("usage: css-has-stream-bench.mjs <out.json> <name>=<dist> …");
const VIEWPORTS = [
  [1440, 900],
  [390, 844],
];
const TARGETS = [7500, 11000];
const WINDOW_MS = 3000;
const MSGS = `document.querySelector('.th .msgs')`;
/** The reply's length: the last turn drawn, the one streaming (a turn holds the member's message and its reply). */
const CH = `(() => { const s = ${MSGS}; if (!s) return 0; const ks = s.querySelectorAll(':scope > [data-k]'); return ks.length ? ks[ks.length - 1].textContent.length : 0; })()`;

async function metrics(app) {
  const { metrics: m } = await app.send("Performance.getMetrics");
  const get = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { rs: get("RecalcStyleDuration") * 1000, rc: get("RecalcStyleCount"), ld: get("LayoutDuration") * 1000, lc: get("LayoutCount") };
}

async function window3s(app) {
  await app.run(`(() => { window.__fr = 0; window.__frOn = true; const f = () => { if (!window.__frOn) return; window.__fr++; requestAnimationFrame(f); }; requestAnimationFrame(f); return true; })()`);
  const ch0 = await app.run(CH);
  const a = await metrics(app);
  const t0 = Date.now();
  await sleep(WINDOW_MS);
  const b = await metrics(app);
  const ms = Date.now() - t0;
  const frames = await app.run(`(window.__frOn = false, window.__fr)`);
  const ch1 = await app.run(CH);
  const rs = b.rs - a.rs, rc = b.rc - a.rc;
  return { RecalcStyleDuration_ms: Math.round(rs), RecalcStyleCount: rc, ms_per_recalc: rc ? +(rs / rc).toFixed(2) : 0, LayoutDuration_ms: Math.round(b.ld - a.ld), LayoutCount: b.lc - a.lc, fps: Math.round((frames * 1000) / ms), ch: [ch0, ch1] };
}

const results = [];
for (const spec of builds) {
  const [name, dist] = spec.split("=");
  for (const [width, height] of VIEWPORTS) {
    const app = await openApp({ width, height, quiet: true, hover: width > 600, dist: resolve(dist), long: 1, entries: 20 });
    try {
      await app.send("Performance.enable", { timeDomain: "timeTicks" });
      const project = app.world.projects[0];
      cmd(app.hub, "thread.create", { project, title: "Bench stream", harness: "claude-code" });
      let id;
      for (let i = 0; i < 100 && !id; i++) {
        id = rows(app.hub, "thread").find((t) => t.project === project && t.title === "Bench stream")?.id;
        if (!id) await sleep(200);
      }
      if (!id) throw new Error("the bench thread was not made");
      const stream = async (tid) => {
        cmd(app.hub, "thread.send", { thread: tid, text: "show me a long stream 600" });
        await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(tid)})?.project ?? ${J(project)}, screen: { kind: "thread", id: ${J(tid)} } }), true)`);
        await app.until(`${MSGS} && location.hash.includes(${J(tid)})`, 30_000);
      };
      await stream(id);
      const row = { build: name, viewport: `${width}x${height}`, thread: "fresh", windows: [] };
      // A fresh thread the stand-in does not answer in time: the seeded long thread instead, as thread-scroll streams.
      if (!(await app.until(`${CH} >= 200`, 45_000).catch(() => false))) {
        console.log(`bench: ${name} ${width}x${height}: the fresh thread drew nothing in 45 s; the seeded long thread instead`);
        cmd(app.hub, "thread.interrupt", { thread: id });
        id = app.world.long[0];
        for (let i = 0; i < 240; i++) {
          const t = rows(app.hub, "thread").find((x) => x.id === id);
          if (t && !t.turn && t.state !== "running") break;
          await sleep(500);
        }
        await stream(id);
        row.thread = "long";
      }
      // The reply's progress, sampled: what the page draws and what the hub holds, so a stream that never grows says why.
      const seen = [];
      const look = async () => {
        const t = rows(app.hub, "thread").find((x) => x.id === id);
        const page = await app.run(`({ ch: ${CH}, turns: ${MSGS}?.querySelectorAll(':scope > [data-k]').length ?? -1, me: ${MSGS}?.querySelectorAll(':scope > article.me').length ?? -1, text: (${MSGS}?.textContent ?? '').length })`).catch((e) => ({ error: String(e) }));
        const v = { at: Date.now(), ...page, state: t?.state ?? null, seq: t?.last_seq ?? null };
        seen.push(v);
        return v;
      };
      row.progress = seen;
      for (const target of TARGETS) {
        const end = Date.now() + 300_000;
        let v = await look();
        while ((v.ch ?? 0) < target && Date.now() < end) {
          await sleep(5_000);
          v = await look();
        }
        if ((v.ch ?? 0) < target) console.log(`bench: ${name} ${width}x${height} reached ${v.ch} of ${target}: ${J(seen.slice(-4))}`);
        // Held at the end, as a reader following the reply is.
        await app.run(`(() => { const s = ${MSGS}; s.scrollTop = s.scrollHeight; return true; })()`);
        row.windows.push({ target, reached: (v.ch ?? 0) >= target, ...(await window3s(app)) });
      }
      cmd(app.hub, "thread.interrupt", { thread: id });
      results.push(row);
      console.log(`bench: ${J(row)}`);
    } catch (e) {
      results.push({ build: name, viewport: `${width}x${height}`, error: String(e?.message ?? e).slice(0, 400) });
      console.log(`bench: ${name} ${width}x${height} failed: ${e?.message ?? e}`);
    } finally {
      await app.close();
    }
  }
}
writeFileSync(outPath, J(results, null, 1));
// A table to read in the job's log.
console.log("\n| build | viewport | target | RecalcStyle ms | count | ms/recalc | Layout ms | fps | ch |\n|---|---|---|---|---|---|---|---|---|");
for (const r of results) {
  if (r.error) console.log(`| ${r.build} | ${r.viewport} | – | error: ${r.error.slice(0, 80)} | | | | | |`);
  else for (const w of r.windows) console.log(`| ${r.build} | ${r.viewport} | ${w.target} | ${w.RecalcStyleDuration_ms} | ${w.RecalcStyleCount} | ${w.ms_per_recalc} | ${w.LayoutDuration_ms} | ${w.fps} | ${w.ch.join("→")} |`);
}
if (results.some((r) => r.error)) process.exitCode = 1;
