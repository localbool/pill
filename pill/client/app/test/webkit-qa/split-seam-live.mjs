// The split's divider and both panes stand on one seam as the share between them moves, in Safari's engine, on the app
// as a person meets it (waves/active #59397, Review 1 P1). The share (`--sp-r`) is not inherited, and WebKit can leave
// an element that takes it with `--sp-r:inherit` at the old value when only the parent's moves: the divider stood up to
// 80px off the seam, over the second thread, until something else restyled it.
//
// So the share is moved on one live page, never a page loaded anew for each ratio: the divider dragged with a real mouse
// and read while held and once let go, Home, the arrow keys, a double press, Swap, and a window narrowed onto the first
// pane's floor; with a thread in the second pane, then with the picker there. Left to right and right to left, on a
// desktop (1440x900, a mouse) and an iPad held sideways (1194x834, coarse). After each: the first pane ends 1px short of
// the seam, the divider's middle is on it, and the second pane starts on it and ends where the room does.
//
//   [PLAYWRIGHT_DIR=<folder with node_modules/playwright>] node test/webkit-qa/split-seam-live.mjs [--engine webkit|chromium] [--dist <built app>] [--out <file.json>]
//
// NEVER take a screenshot in here: Playwright's restyles the page and hides the fault. `--dist` runs another build, the
// control: it must fail on one whose divider only inherits the share. `--out` keeps every position read, to compare two
// builds. Without PLAYWRIGHT_DIR, the app's own playwright-core. Run by hand; `npm test` does not run it. Needs `npm run
// build` and the hub and stand-in node in pill/target/release (test/webkit-qa/boat.sh's first steps). Exit 1 on a failed
// check, 2 when the app could not be driven.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const ENGINE = arg("engine", "webkit");
const DIST = arg("dist", "");
const OUT = arg("out", "");
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false },
  { id: "ipad-landscape", width: 1194, height: 834, coarse: true },
];

const DIV = ".app.r27 > .sp-div";
const SECOND = ".app.r27 > :is(.th.pane, .sp-pick-slot)[data-split-role=secondary]";
/** Every box the seam is told by, once two frames have been drawn. Read once a step. */
const READ = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const r2 = (x) => Math.round(x * 100) / 100;
  const box = (q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return [r2(r.left), r2(r.right)]; };
  const s = __pill.split.state();
  done({
    ratio: s.ratio,
    room: box('.app.r27 > .sp-ws'),
    first: box('.app.r27 > .th.pane[data-split-role=primary]'),
    div: box(${J(DIV)}),
    second: box(${J(SECOND)}),
    slot: !!document.querySelector('.app.r27 > .sp-pick-slot'),
  });
})))`;

/** What is off the seam in a reading, in words; empty when all of it stands where it should. */
function off(g, rtl) {
  if (!g.room || !g.first || !g.div || !g.second) return [`not drawn: ${J(g)}`];
  const [left, right] = g.room;
  const seam = rtl ? right - g.ratio * (right - left) : left + g.ratio * (right - left);
  const [start, end] = rtl ? [1, 0] : [0, 1];
  const out = [];
  const at = (what, got, want) => {
    if (Math.abs(got - want) > 0.6) out.push(`${what} at ${got}, not ${Math.round(want * 100) / 100}`);
  };
  at("the first pane's start", g.first[start], g.room[start]);
  at("the first pane's end", g.first[end], seam + (rtl ? 1 : -1));
  at("the divider's middle", (g.div[0] + g.div[1]) / 2, seam);
  at("the second pane's start", g.second[start], seam);
  at("the second pane's end", g.second[end], g.room[end]);
  return out;
}

async function startDemo() {
  const dir = mkdtempSync(join(tmpdir(), "pill-split-seam-"));
  const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", "0", "--dir", dir, "--quiet", ...(DIST ? ["--dist", resolve(DIST)] : [])], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start: ${log.slice(-2000)}`)), 180_000);
    demo.stdout.on("data", (d) => {
      log += d;
      const m = /\bapp: http:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
      if (m) (clearTimeout(t), res(Number(m[1])));
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`))));
  }).catch((e) => {
    demo.kill();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  });
  return { dir, demo, port, threads: JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8")).threads };
}

const read = [];
let bad = 0;

async function cell(browser, world, view, dir) {
  const rtl = dir === "rtl";
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, ...(view.coarse ? { hasTouch: true, isMobile: true, userAgent: IPAD } : {}) });
  try {
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
    const page = await ctx.newPage();
    const run = (expr) => page.evaluate(expr);
    const until = async (expr, ms = 30_000) => {
      const end = Date.now() + ms;
      while (!(await run(expr).catch(() => null))) {
        if (Date.now() > end) throw new Error(`${view.id} ${dir}: not in time: ${expr.slice(0, 200)}`);
        await sleep(60);
      }
    };
    await page.goto(`http://127.0.0.1:${world.port}/`);
    await until(`!!globalThis.__pill?.split && !!document.querySelector('.app.r27')`, 60_000);
    if ((await run(`matchMedia('(pointer: coarse)').matches`)) !== view.coarse) throw new Error(`${view.id}: not the pointer asked for`);
    await run(`(document.documentElement.dir = ${J(dir)}, true)`);
    const [a, b] = world.threads;
    await until(`!!__pill.the().row('thread', ${J(a)})`);
    await run(`(__pill.go({ project: __pill.the().row('thread', ${J(a)})?.project ?? null, screen: { kind: "thread", id: ${J(a)} } }), true)`);
    await until(`location.hash.includes(${J(a)}) && !!document.querySelector('.app.r27 > .th.pane .thh')`);

    let last = null;
    /** After `act`: everything on the seam, and the share really moved (`moves`) or the step would prove nothing. */
    const step = async (name, act, { moves = true } = {}) => {
      await act();
      const g = await run(READ);
      const wrong = off(g, rtl);
      if (moves && last && Math.abs(g.ratio - last.ratio) < 0.02) wrong.push(`the share never moved from ${last.ratio}`);
      last = g;
      const where = `${view.id} ${dir} ${g.slot ? "picker" : "thread"}: ${name}`;
      read.push({ where, ...g });
      if (wrong.length) bad++;
      console.log(`${wrong.length ? "FAIL" : "ok  "} ${where}, share ${Math.round(g.ratio * 1000) / 1000}${wrong.length ? `: ${wrong.join("; ")}` : ""}`);
    };
    const middle = () => run(`(() => { const r = document.querySelector(${J(DIV)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    const press = async (key, times = 1) => {
      await run(`(document.querySelector(${J(DIV)}).focus({ preventScroll: true }), true)`);
      for (let i = 0; i < times; i++) await page.keyboard.press(key);
    };
    const drag = async (dx) => {
      await step(`dragged ${dx}px, still held`, async () => {
        const [x, y] = await middle();
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) {
          await page.mouse.move(x + (dx * i) / 8, y);
          await sleep(20);
        }
      });
      await step("let go", () => page.mouse.up(), { moves: false });
    };
    const both = async () => {
      await drag(-60);
      await step("Home", () => press("Home"));
      await step("the right arrow, twice", () => press("ArrowRight", 2));
      await step("a double press", async () => page.mouse.dblclick(...(await middle())));
    };

    // A thread in the second pane.
    await until(`document.querySelectorAll('.app.r27.sp-on > .th.pane').length === 2 || (__pill.split.open(${J(b)}), false)`);
    await step("opened", () => run(`(__pill.split.ratio(0.5), true)`), { moves: false });
    await both();
    await drag(60);
    await step(
      "Swap",
      async () => {
        await run(`(document.querySelector('.sp-bar [aria-label="Swap panes"]').click(), true)`);
        await until(`document.querySelector('.app.r27 > .th.pane[data-split-role=primary]')?.dataset.splitThread === ${J(b)} && document.querySelector('.app.r27 > .th.pane[data-split-role=secondary]')?.dataset.splitThread === ${J(a)}`);
      },
      { moves: false },
    );
    await drag(-110);
    await step("0 on the keyboard", () => press("0"));

    // The picker standing in for the second pane.
    await run(`(__pill.split.close(), true)`);
    await until(`!document.querySelector(${J(DIV)})`);
    await run(`(__pill.split.picker(), true)`);
    await until(`!!document.querySelector('.app.r27.sp-on > .sp-pick-slot .sp-pick-q')`);
    await step("opened", () => sleep(100), { moves: false });
    await both();
    // At the first pane's 360px floor, a window narrowed moves the share from an observer of the room, not from a press.
    await step("the first pane at its floor", () => run(`(__pill.split.ratio(0.1), true)`));
    await step("the window narrowed on it", async () => {
      await page.setViewportSize({ width: view.width - 80, height: view.height });
      await until(`__pill.split.state().ratio !== ${last.ratio}`, 10_000);
    });
    // A thread picked there takes the slot's place on the same seam.
    await step("a thread opened from it", () => run(`(__pill.split.open(${J(a)}), true)`).then(() => until(`document.querySelectorAll('.app.r27.sp-on > .th.pane').length === 2`)), { moves: false });
    await step("Home", () => press("Home"));
  } finally {
    await ctx.close();
  }
}

let world = null;
let browser = null;
try {
  const dir = process.env.PLAYWRIGHT_DIR;
  const pw = dir ? createRequire(join(resolve(dir), "package.json"))("playwright") : await import("playwright-core");
  world = await startDemo();
  if ((world.threads?.length ?? 0) < 2) throw new Error("the demo has no two threads to put side by side");
  browser = await pw[ENGINE].launch();
  console.log(`engine ${ENGINE} ${browser.version()}`);
  for (const view of VIEWS) for (const dir of ["ltr", "rtl"]) await cell(browser, world, view, dir);
  if (OUT) writeFileSync(resolve(OUT), J(read, null, 1));
  console.log(`SPLIT_SEAM ${ENGINE}${DIST ? " (another build)" : ""}: ${bad ? `FAILED ${bad} of ${read.length}` : `ok, ${read.length} of ${read.length}`}`);
  process.exitCode = bad ? 1 : 0;
} catch (e) {
  console.error(e);
  console.log(`SPLIT_SEAM ${ENGINE}: could not be run`);
  process.exitCode = 2;
} finally {
  await browser?.close().catch(() => {});
  if (world) {
    const gone = new Promise((r) => world.demo.once("exit", r));
    world.demo.kill();
    await Promise.race([gone, sleep(5000)]);
    rmSync(world.dir, { recursive: true, force: true });
  }
}
process.exit();
