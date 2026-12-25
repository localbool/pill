// What styling a long thread costs, build against build on one host: opening it, the first wheel over it, the pointer
// moving in, across and out, and each piece of a reply streaming into it (wiki engineering/web-perf-findings). The
// thread is one turn of 2,000 steps (demo/seed.mjs `MANY_STEPS_ASK`), which draws its last hundred or so: the list
// cannot cut a turn. The builds take turns, round by round, each in a demo of its own, as a host's load alone moves
// these numbers two- or threefold. Not a test.
//
//   CHROME=… node test/style-recalc-bench.mjs <out.json> [--rounds 3] <name>=<dist> [<name>=<dist> …]

import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 1 << 28 }).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const argv = process.argv.slice(2);
const at = argv.indexOf("--rounds");
const ROUNDS = at >= 0 ? Number(argv.splice(at, 2)[1]) : 3;
const [outPath, ...builds] = argv;
if (!outPath || !builds.length) throw new Error("usage: style-recalc-bench.mjs <out.json> [--rounds n] <name>=<dist> …");
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

async function measure(dist) {
  const app = await openApp({ dist: resolve(dist), quiet: true, hover: true, width: 1440, height: 900, scale: 1 });
  try {
    const project = app.world.projects[0];
    const make = async (title, text) => {
      cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
      let id;
      for (let i = 0; i < 100 && !id; i++) (id = rows(app.hub, "thread").find((t) => t.title === title)?.id) || (await sleep(200));
      cmd(app.hub, "thread.send", { thread: id, text });
      return id;
    };
    const long = await make("Bench steps", "show me many steps 2000"), short = await make("Bench short", "show me a compaction");
    for (let i = 0; ; i++) {
      const t = rows(app.hub, "thread").filter((x) => x.id === long || x.id === short);
      if (t.every((x) => !x.turn && x.state !== "running" && Number(x.last_seq ?? 0) > 3)) break;
      if (i > 600) throw new Error("the threads were not told in 10 minutes");
      await sleep(1000);
    }
    await app.send("Performance.enable", { timeDomain: "timeTicks" });
    const metrics = async () => {
      const { metrics: m } = await app.send("Performance.getMetrics");
      const get = (k) => m.find((x) => x.name === k)?.value ?? 0;
      return { style: get("RecalcStyleDuration") * 1000, layout: get("LayoutDuration") * 1000, count: get("RecalcStyleCount") };
    };
    const settle = () => app.run("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))");
    const cost = async (f) => {
      const a = await metrics();
      const value = await f();
      await settle();
      const b = await metrics();
      return { style: b.style - a.style, layout: b.layout - a.layout, count: b.count - a.count, value };
    };
    const mouse = (type, x, y, more = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...more });
    const away = async () => (await mouse("mouseMoved", 5, 895), await settle());
    const go = (id) => app.run(`(async () => { __pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } }); const t0 = __pill.marks.asked; for (let i = 0; i < 2000 && __pill.marks.shown === 0; i++) await new Promise((r) => requestAnimationFrame(r)); return __pill.marks.shown - t0; })()`);
    await go(long), await sleep(1500);
    const r = { elements: await app.run("document.querySelectorAll('.th *').length"), open: [], openStyle: [], wheel: [], wheelFrame: [], hoverIn: [], hoverMove: [], hoverOut: [] };
    const c = await app.run("(() => { const b = document.querySelector('.th .msgs').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()");
    for (let i = 0; i < 6; i++) {
      await away();
      await go(short), await sleep(300);
      const o = await cost(() => go(long));
      r.open.push(o.value), r.openStyle.push(o.style);
      await sleep(600);
      // The first wheel after an open: its style, and the longest the page went without a frame.
      await app.run("(() => { window.__gap = 0; let t = performance.now(); window.__on = true; const f = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - t); t = n; if (window.__on) requestAnimationFrame(f); }; requestAnimationFrame(f); })()");
      r.wheel.push((await cost(() => mouse("mouseWheel", ...c, { deltaX: 0, deltaY: -240 }))).style);
      r.wheelFrame.push(await app.run("(window.__on = false, window.__gap)"));
      await away();
      r.hoverIn.push((await cost(() => mouse("mouseMoved", ...c))).style);
      r.hoverMove.push((await cost(() => mouse("mouseMoved", c[0], c[1] - 180))).style);
      r.hoverOut.push((await cost(() => mouse("mouseMoved", 5, 895))).style);
    }
    // A reply streaming in under the long turn, held at the thread's end.
    cmd(app.hub, "thread.send", { thread: long, text: "show me a long stream 600" });
    // The streamed reply itself, by its own words: the long turn over it is the last one drawn until it begins.
    const drawn = "([...document.querySelectorAll('.th .msgs>[data-k]')].at(-1)?.textContent ?? '').split('Read through part').length > 1 ? [...document.querySelectorAll('.th .msgs>[data-k]')].at(-1).textContent.length : 0";
    await go(long);
    // The stand-in may take a while to start on it; a reply that never draws says what the page and the hub hold.
    await app.until(`(${drawn}) > 400 && (${drawn}) < 30000`, 180_000).catch(async (e) => {
      const t = rows(app.hub, "thread").find((x) => x.id === long);
      throw new Error(`${e.message}\nhub: ${J({ state: t?.state, seq: t?.last_seq, turn: !!t?.turn })}\npage: ${J(await app.run("[...document.querySelectorAll('.th .msgs>*')].slice(-6).map((x) => [x.tagName, x.className, x.dataset.k ?? null, x.textContent.length])"))}`);
    });
    await app.run("(() => { const s = document.querySelector('.th .msgs'); s.scrollTop = s.scrollHeight; })()");
    const from = await app.run(drawn), a = await metrics(), t0 = Date.now();
    await sleep(8000);
    const b = await metrics(), secs = (Date.now() - t0) / 1000, grew = (await app.run(drawn)) - from;
    // The stand-in says 12 characters every 60 ms.
    r.streamStylePerSec = (b.style - a.style) / secs;
    r.streamStylePerUpdate = (b.style - a.style) / Math.max(1, grew / 12);
    r.streamGrew = grew;
    cmd(app.hub, "thread.interrupt", { thread: long });
    const m = { elements: r.elements };
    for (const [k, v] of Object.entries(r)) if (k !== "elements") m[k] = +(Array.isArray(v) ? median(v) : v).toFixed(2);
    return { ...m, all: r };
  } finally {
    await app.close();
  }
}

const results = [];
for (let round = 1; round <= ROUNDS; round++)
  for (const spec of round % 2 ? builds : [...builds].reverse()) {
    const [name, dist] = spec.split("=");
    const r = await measure(dist);
    results.push({ round, build: name, ...r });
    const { all, ...shown } = r;
    console.log(`RECALC round ${round} ${name} ${J(shown)}`);
    writeFileSync(outPath, J(results, null, 1));
  }
const keys = ["elements", "open", "openStyle", "wheel", "wheelFrame", "hoverIn", "hoverMove", "hoverOut", "streamStylePerSec", "streamStylePerUpdate"];
console.log(`\n| median of ${ROUNDS} rounds | ${keys.join(" | ")} |\n|---|${keys.map(() => "---:").join("|")}|`);
for (const name of new Set(results.map((r) => r.build))) {
  const mine = results.filter((r) => r.build === name);
  console.log(`| ${name} | ${keys.map((k) => median(mine.map((r) => r[k]))).join(" | ")} |`);
}
