// A long thread let go of from its end and flung up, in Safari's engine (Playwright WebKit) on the app as a person
// meets it (demo/run.mjs: a real hub, a stand-in node, the built app, one thread of a long history), at Phone 390x844
// and iPad landscape 1194x834 (coarse pointer, touch) and Desktop 1440x900 (wave #26903, thread scroll on a fling).
// Every frame is sampled as it is about to be drawn (a resize watch made after the thread's, fed a resize each frame):
//   - the first wheel up from the end lets go of it with no frame drawn with the turn read moved (no jump);
//   - flung up mid-thread, the scroll is never written while turns are above those drawn, and no frame jumps;
//   - at rest, what the spacer took up is given back with the turn read still;
//   - no uncaught error in the page all along, "ResizeObserver loop completed with undelivered notifications" above all.
// Fail-loud: any failed check or page error exits 1 (2: the harness could not start). A JSON report goes to --out.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/thread-fling.mjs --out <file.json> [--only phone,ipad-landscape]
//
// Needs `npm run build` (dist/) and the hub and stand-in node in pill/target/release (test/webkit-qa/boat.sh builds them).

import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = resolve(arg("out", join(tmpdir(), "webkit-thread-fling.json")));
const DIST = arg("dist", "");
const ONLY = (arg("only", "") ?? "").split(",").filter(Boolean);
const REST_MS = 400;

const CELLS = [
  { id: "phone", width: 390, height: 844, coarse: true, dsf: 3, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
  { id: "ipad-landscape", width: 1194, height: 834, coarse: true, dsf: 2, ua: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
  { id: "desktop", width: 1440, height: 900, coarse: false, dsf: 2 },
].filter((c) => !ONLY.length || ONLY.includes(c.id));

const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function startDemo() {
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-webkit-fling-"));
  const args = [join(APP, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--long", "1", "--entries", "600", ...(DIST ? ["--dist", resolve(DIST)] : [])];
  const demo = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 180s: ${log.slice(-3000)}`)), 180_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  const hub = join(dir, "hub");
  const id = world.long[0];
  for (let i = 0; ; i++) {
    const t = rows(hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) > 300 && !t.turn && t.state !== "running") break;
    if (i > 400) throw new Error("the long history was not told in time");
    await sleep(500);
  }
  return { port, dir, hub, id, demo };
}

const MSGS = `document.querySelector('.th .msgs')`;
// As test/thread-scroll.test.mjs PROBE: every write to the scroll, every scroll the app did not write, every frame.
const PROBE = `(() => {
  const s = ${MSGS};
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const t = (window.__t = { log: [], frames: [], moves: [], sampling: false });
  Object.defineProperty(s, 'scrollTop', {
    configurable: true,
    get() { return d.get.call(this); },
    set(v) { const from = d.get.call(this); const vsp = !!(this.firstElementChild && this.firstElementChild.classList.contains('vsp')); d.set.call(this, v); const to = d.get.call(this); t.log.push({ from, to, vsp, end: Math.abs(to - (this.scrollHeight - this.clientHeight)) < 2, at: performance.now() }); },
  });
  let seenTop = d.get.call(s), seenWrites = 0;
  s.addEventListener('scroll', () => {
    const now = d.get.call(s);
    let wrote = 0;
    for (const w of t.log.slice(seenWrites)) wrote += w.to - w.from;
    if (Math.abs(now - seenTop - wrote) > 0.5) t.moves.push(performance.now());
    seenTop = now;
    seenWrites = t.log.length;
  });
  t.box = () => s.getBoundingClientRect();
  t.turns = () => [...s.querySelectorAll(':scope > [data-k]')];
  t.y = (k) => { const a = s.querySelector(':scope > [data-k="' + CSS.escape(k) + '"]'); return a ? a.getBoundingClientRect().top - t.box().top : null; };
  // The turn across the middle of the screen; between two (a gap there), the first one below it on screen.
  t.mid = () => { const r = t.box(), y = r.top + r.height / 2; const all = t.turns(); const a = all.find((a) => { const b = a.getBoundingClientRect(); return b.top <= y && b.bottom > y; }) ?? all.find((a) => { const b = a.getBoundingClientRect(); return b.top > y && b.top < r.bottom; }); return a ? a.dataset.k : null; };
  t.state = () => ({ top: d.get.call(s), gap: s.scrollHeight - s.clientHeight - d.get.call(s), writes: t.log.length, jump: !!document.querySelector('.th .desk-dn'), vsp: !!(s.firstElementChild && s.firstElementChild.classList.contains('vsp')) });
  t.still = () => new Promise((done) => {
    let last = null, same = 0, n = 0;
    (function look() { const k = t.mid(); const now = J([d.get.call(s), k, k && t.y(k)]); same = now === last ? same + 1 : 0; last = now; if (same >= 6 || ++n > 400) return done(same >= 6); requestAnimationFrame(look); })();
  });
  const J = JSON.stringify;
  const dummy = document.createElement('div');
  dummy.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0';
  document.body.append(dummy);
  new ResizeObserver(() => {
    if (!t.sampling) return;
    const ys = {};
    for (const a of t.turns()) ys[a.dataset.k] = a.getBoundingClientRect().top - t.box().top;
    t.frames.push({ top: d.get.call(s), writes: t.log.length, ys, mid: t.mid() });
  }).observe(dummy);
  (function tick() { dummy.style.width = dummy.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(tick); })();
  return true;
})()`;
const JUMPS = `(() => {
  const t = window.__t, out = [];
  for (let i = 1; i < t.frames.length; i++) {
    const a = t.frames[i - 1], b = t.frames[i], k = a.mid;
    if (!k || a.ys[k] === undefined || b.ys[k] === undefined) continue;
    let wrote = 0;
    for (const w of t.log.slice(a.writes, b.writes)) wrote += w.to - w.from;
    const own = b.top - a.top - wrote, moved = b.ys[k] - a.ys[k];
    if (Math.abs(moved + own) > 2) out.push({ frame: i, k, moved: Math.round(moved), own: Math.round(own), wrote: Math.round(wrote) });
  }
  return { frames: t.frames.length, jumps: out };
})()`;
const MID_FLING = `(() => { const t = window.__t; return t.log.filter((w) => w.vsp && !w.end && t.moves.some((m) => m <= w.at + 1 && w.at - m < 120)).map((w) => [Math.round(w.from), Math.round(w.to)]); })()`;

async function runCell(webkit, demo, cell) {
  const rec = { id: cell.id, viewport: `${cell.width}x${cell.height}@${cell.dsf}`, coarse: cell.coarse, checks: [], observed: {}, page_errors: [] };
  const check = (name, ok, detail) => {
    rec.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail: J(detail).slice(0, 1500) }) });
    console.log(`  ${ok ? "✓" : "✖"} ${cell.id}: ${name}${ok ? "" : ` ${J(detail).slice(0, 500)}`}`);
  };
  const browser = await webkit.launch();
  rec.browser = `WebKit ${browser.version()}`;
  try {
    const ctx = await browser.newContext({ viewport: { width: cell.width, height: cell.height }, deviceScaleFactor: cell.dsf, hasTouch: cell.coarse, isMobile: cell.coarse, ...(cell.ua ? { userAgent: cell.ua } : {}), colorScheme: "dark" });
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    page.on("pageerror", (e) => rec.page_errors.push(String(e?.message ?? e).slice(0, 400)));
    const run = (expr) => page.evaluate(expr);
    const until = async (expr, ms = 30_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await page.evaluate(expr).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 200)}`);
        await sleep(60);
      }
    };
    await page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
    await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock')`, 60_000);
    await run(`(__pill.go({ project: __pill.the().row('thread', ${J(demo.id)})?.project ?? null, screen: { kind: "thread", id: ${J(demo.id)} } }), true)`);
    await until(`${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
    await sleep(1_500);
    await run(PROBE);
    const at = await run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height * 0.3) }; })()`);
    if (!cell.coarse) await page.mouse.move(at.x, at.y);
    // Scrolls up by `dy`: a mouse's wheel on the desktop; on a finger's cell (mobile WebKit has no wheel, and Playwright no
    // touch drag) the momentum after a finger is lifted, as the compositor runs it: the scroll moved a frame at a time,
    // fast and slowing, with no input event and nothing written by the app. `frames` 1: all of it in one frame.
    const scrollUp = async (dy, frames = 0) => {
      if (!cell.coarse) {
        if (frames === 1) return page.mouse.wheel(0, -dy);
        let left = dy;
        for (let v = left / 12; left > 0; v = Math.max(8, v * 0.9)) {
          const step = Math.min(left, Math.round(v));
          await page.mouse.wheel(0, -step);
          left -= step;
          await sleep(16);
        }
        return;
      }
      await run(`new Promise((done) => {
        const s = ${MSGS}, d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        let left = ${dy}, v = ${frames === 1 ? dy : dy / 12};
        (function f() {
          if (left <= 0) return done(true);
          const step = Math.min(left, Math.round(v));
          d.set.call(s, d.get.call(s) - step);
          left -= step;
          v = Math.max(8, v * 0.9);
          requestAnimationFrame(f);
        })();
      })`);
    };

    // 1. Let go of the end by a first wheel up, every frame sampled.
    await run(`(window.__t.frames = [], window.__t.sampling = true)`);
    await sleep(250);
    await scrollUp(399, 1);
    await run(`window.__t.still()`);
    await sleep(REST_MS);
    await run(`window.__t.still()`);
    await run(`(window.__t.sampling = false)`);
    const off = await run(`window.__t.state()`);
    check("the first wheel up lets go of the end", off.jump && off.gap > 100, off);
    const detach = await run(JUMPS);
    rec.observed.detach = { frames: detach.frames, jumps: detach.jumps.length, writes: off.writes };
    check("no frame jumps as the end is let go of", detach.frames > 10 && detach.jumps.length === 0, detach.jumps.slice(0, 6));

    // 2. Flung up mid-thread, six times.
    await run(`(window.__t.frames = [], window.__t.sampling = true)`);
    const from = await run(`window.__t.state()`);
    const w0 = from.writes;
    for (let i = 0; i < 6; i++) {
      await scrollUp(Math.round(cell.height * 1.6));
      await sleep(120);
    }
    await run(`window.__t.still()`);
    await run(`(window.__t.sampling = false)`);
    const mid = await run(`window.__t.state()`);
    check("flung a long way up, turns still above those drawn", from.top - mid.top > cell.height * 3 && mid.vsp, { from: from.top, to: mid.top, vsp: mid.vsp });
    const writes = await run(MID_FLING);
    const fl = await run(JUMPS);
    rec.observed.fling = { frames: fl.frames, jumps: fl.jumps.length, midFlingWrites: writes.length, writes: mid.writes - w0 };
    check("no write mid-fling while turns are above those drawn", writes.length === 0, writes.slice(0, 6));
    check("no frame jumps mid-fling", fl.frames > 20 && fl.jumps.length === 0, fl.jumps.slice(0, 6));

    // 3. At rest: given back, the turn read still.
    const k = await run(`window.__t.mid()`);
    const y0 = await run(`window.__t.y(${J(k)})`);
    await sleep(REST_MS);
    await run(`window.__t.still()`);
    const y1 = await run(`window.__t.y(${J(k)})`);
    rec.observed.giveBack = { k, y0, y1 };
    check("the turn read held as what the spacer took up is given back", y1 !== null && Math.abs(y1 - y0) <= 1, { k, y0, y1 });

    const ro = rec.page_errors.filter((e) => /ResizeObserver loop/i.test(e));
    rec.observed.resizeObserverLoopErrors = ro.length;
    check("no ResizeObserver loop error in the page", ro.length === 0, ro.slice(0, 3));
    check("no uncaught error in the page", rec.page_errors.length === 0, rec.page_errors.slice(0, 3));
    await ctx.close();
  } catch (e) {
    check("cell runs", false, String(e?.stack ?? e));
  } finally {
    await browser.close();
  }
  return rec;
}

async function main() {
  const report = { tool: "pill/client/app/test/webkit-qa/thread-fling.mjs", commit: process.env.QA_COMMIT ?? null, started: new Date().toISOString(), cells: [], ok: false };
  let demo = null;
  let code = 1;
  try {
    const dir = process.env.PLAYWRIGHT_DIR;
    const { webkit } = dir ? createRequire(join(resolve(dir), "package.json"))("playwright") : await import("playwright");
    demo = await startDemo();
    console.log(`demo on :${demo.port}, thread ${demo.id}; cells: ${CELLS.map((c) => c.id).join(", ")}`);
    for (const cell of CELLS) {
      console.log(`== ${cell.id}`);
      report.cells.push(await runCell(webkit, demo, cell));
    }
    report.ok = report.cells.length === CELLS.length && report.cells.every((c) => c.checks.length > 0 && c.checks.every((k) => k.ok));
    code = report.ok ? 0 : 1;
  } catch (e) {
    report.harness_error = String(e?.stack ?? e).slice(0, 4000);
    console.error(`harness error: ${report.harness_error}`);
    code = 2;
  } finally {
    report.finished = new Date().toISOString();
    writeFileSync(OUT, `${J(report, null, 1)}\n`);
    if (demo) {
      demo.demo.kill("SIGTERM");
      await sleep(500);
      rmSync(demo.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  const all = report.cells.flatMap((c) => c.checks);
  console.log(`WEBKIT_FLING_RESULT ${report.ok ? "PASS" : "FAIL"} cells=${report.cells.length}/${CELLS.length} checks=${all.filter((k) => k.ok).length}/${all.length} ${J(report.cells.map((c) => ({ id: c.id, browser: c.browser, ...c.observed, errors: c.page_errors.length })))} exit=${code}`);
  process.exit(code);
}

main();
