// How long a phone stands still after a tap before the screen moves, in Safari's engine (the iPhone and iPad apps, the
// PWA): Playwright's WebKit on the app as a person meets it (demo/run.mjs), a phone 390x844 with a finger. WebKit lands a
// `history.go` long after it is asked, and paints between a popstate and its hashchange, so Chrome's suite
// (n9b-spatial-transitions-browser.test.mjs) alone does not say what an iPhone shows.
//
//   PLAYWRIGHT_DIR=<folder with node_modules/playwright> node test/webkit-qa/nav-zero-delay.mjs [--engine webkit|chromium] [--out <dir>] [--runs <taps>] [--measure]
//
// Real taps: a thread's row in the list (`RUNS` cold threads, each opened for the first time), then the thread's own Back.
// Each frame from the finger's release on is read before it is painted. Said for each: when the address or the place
// moved, when the first frame of the move stood on screen, and any blank frame (neither the list nor a pane drawn, or a
// pane part way across with nothing under it). Then the push and the pop pictured part way, dark and light.
//
// What is checked is no number of milliseconds, which would say how fast this machine draws: that the first frame after
// the click is the move's already, so nothing was waited for, and that Back's is drawn before the history has landed.
//
// Needs `npm run build` and the hub and stand-in node in pill/target/release (test/webkit-qa/boat.sh's first steps). Exit
// 1 on a failed check; `--measure` only says the numbers (a commit from before the change, to compare).

import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HUB = resolve(APP, "../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const ENGINE = arg("engine", "webkit");
const MEASURE = process.argv.includes("--measure");
const OUT = resolve(arg("out", join(APP, "qa-out/nav-zero-delay")));
const RUNS = Number(arg("runs", "4"));
mkdirSync(OUT, { recursive: true });

const lines = [];
const say = (s) => (lines.push(s), console.log(s));
let failed = 0;
const check = (name, ok, got) => {
  if (!ok && !MEASURE) failed++;
  say(`${ok ? "PASS" : MEASURE ? "MISS" : "FAIL"} ${name}${ok ? "" : ` (got ${J(got)?.slice(0, 700)})`}`);
};

const dir = mkdtempSync(join(tmpdir(), "pill-nav-webkit-"));
const demo = spawn(process.execPath, [join(APP, "demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0", "--quiet"], { stdio: ["ignore", "pipe", "pipe"] });
let log = "";
demo.stderr.on("data", (d) => (log += d));
const port = await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error(`the demo did not start: ${log.slice(-2000)}`)), 120_000);
  demo.stdout.on("data", (d) => {
    log += d;
    const m = /\bapp: http:\/\/127\.0\.0\.1:(\d+)\//.exec(log);
    if (m) (clearTimeout(t), res(Number(m[1])));
  });
  demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
});
const hub = join(dir, "hub");
const cmd = (name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }).toString());
// A project of its own. Past six rows the list folds the rest: unfolded before the first tap.
const project = cmd("project.create", { name: "Timing" }).result.output.row.id;
const threads = Array.from({ length: RUNS + 2 }, (_, i) => cmd("thread.create", { project, title: `Cold thread ${i + 1}`, harness: "claude-code" }).result.output.row.id);

/** Every frame for `ms` from the next click on, each read before it is painted. */
const WATCH = (ms) => `(() => {
  const app = document.querySelector('.app.r27.phn');
  const seen = (e) => !!e && e.getClientRects().length > 0;
  const front = () => [...app.querySelectorAll(':scope > :is(.main, .th)')].find(seen) ?? null;
  const was = front();
  const side = app.classList.contains('side');
  const from = location.hash;
  window.__walk = new Promise((done) => {
    addEventListener('click', () => {
      const t0 = performance.now();
      const frames = [];
      const look = () => {
        const p = front();
        const col = app.querySelector(':scope > .col');
        frames.push({ t: Math.round(performance.now() - t0), pane: p ? p.className.split(' ')[0] : null, old: !!p && p === was, left: p ? Math.round(p.getBoundingClientRect().left) : null, col: seen(col), ghost: !!document.querySelector('.u-tx-ghost'), drawn: app.classList.contains('side') !== side || front() !== was, moved: location.hash !== from });
        performance.now() - t0 < ${ms} ? requestAnimationFrame(look) : done(frames);
      };
      requestAnimationFrame(look);
    }, { capture: true, once: true });
  });
  return true;
})()`;
/** Holds every move the page starts at \`share\` of its time, until \`null\`. */
const HOLD = `(() => {
  const real = Element.prototype.animate;
  window.__share = null;
  window.__heldNow = [];
  Element.prototype.animate = function (k, o) {
    const a = real.call(this, k, o);
    if (window.__share !== null && o && o.id === 'n9b') (a.pause(), (a.currentTime = o.duration * window.__share), __heldNow.push(a));
    return a;
  };
})()`;

const pw = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "/tmp/pw-webkit"), "package.json"))("playwright");
const browser = await pw[ENGINE].launch();
say(`engine ${ENGINE} ${browser.version()}`);
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

try {
  for (const mode of ["ink", "paper"]) {
    const theme = mode === "ink" ? "dark" : "light";
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, userAgent: IPHONE, colorScheme: theme });
    await ctx.addInitScript("globalThis.__PILL_TEST__ = true; globalThis.__PILL_MOTION__ = true;");
    await ctx.addInitScript(HOLD);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => check(`${theme}: no error in the page`, false, String(e?.stack ?? e)));
    const run = (expr) => page.evaluate(expr);
    const until = async (expr, ms = 20_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const got = await run(expr).catch(() => null);
        if (got) return got;
        if (Date.now() > end) throw new Error(`not in time: ${expr}`);
        await sleep(40);
      }
    };
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}`);
    await until(`typeof __pill !== 'undefined' && !!document.querySelector('.app.r27.phn')`, 60_000);
    await run(`(__pill.go({ project: ${J(project)}, screen: { kind: "none" } }), true)`);
    const LIST = `!!document.querySelector('.app.r27.phn.side') && !document.querySelector('.u-tx-ghost, .u-tx-scrim, .u-tx-plate')`;
    const ROW = (id) => `document.querySelector('.col li.trw[data-row-id="${id}"] > .row')`;
    await until(`${LIST} && !!document.querySelector('.col li.trw[data-row-id] > .row')`);
    await run(`([...document.querySelectorAll('.app.r27.phn > .col button')].find((b) => /^Show \\d+ more/.test(b.textContent.trim()))?.click(), true)`);
    await until(`${threads.map((id) => `!!${ROW(id)}`).join(" && ")}`);
    await sleep(1500);
    const press = async (expr) => {
      await run(`(${expr}.scrollIntoView({ block: 'center' }), true)`);
      await sleep(150);
      const at = await run(`(() => { const r = ${expr}.getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })()`);
      await page.touchscreen.tap(at.x, at.y);
    };
    const BACK = `[...document.querySelectorAll('.app.r27.phn > .th .thh .u-cr-it[data-parent]>.u-cr-a')].find((b) => b.getClientRects().length)`;
    const OPEN = (id) => `location.hash.includes(${J(id)}) && !!${BACK} && !document.querySelector('.u-tx-scrim')`;

    if (theme === "dark") {
      const push = [];
      const pop = [];
      const blank = [];
      const landed = [];
      const first = { push: [], pop: [] };
      for (const id of threads.slice(0, RUNS)) {
        await run(WATCH(900));
        await press(ROW(id));
        let frames = await run(`window.__walk`);
        push.push(frames.find((f) => f.drawn)?.t ?? null);
        first.push.push(frames[0]);
        blank.push(...frames.filter((f) => (f.pane === null && !f.col) || (f.left > 1 && !f.col)).map((f) => ({ push: f })));
        await until(OPEN(id));
        await sleep(300);
        await run(WATCH(900));
        await press(BACK);
        frames = await run(`window.__walk`);
        pop.push(frames.find((f) => f.drawn)?.t ?? null);
        first.pop.push(frames[0]);
        landed.push(frames.find((f) => f.moved)?.t ?? null);
        blank.push(...frames.filter((f) => f.pane === null && !f.col).map((f) => ({ pop: f })));
        await until(LIST);
        await sleep(300);
      }
      const mid = (a) => {
        const s = [...a].sort((x, y) => x - y);
        return Math.round((s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2);
      };
      say(`NUMBERS tap to a cold thread's first frame (ms): ${J(push)} median ${mid(push)}`);
      say(`NUMBERS Back to the list's first frame (ms): ${J(pop)} median ${mid(pop)}`);
      say(`NUMBERS Back to the history's landing (ms): ${J(landed)} median ${mid(landed)}`);
      say(`NUMBERS blank frames: ${blank.length}`);
      check("a tap on a cold thread: the first frame after it is the thread's", first.push.every((f) => f.drawn && f.pane === "th" && !f.old), first.push);
      check("Back: the first frame after it is the list's, the history not landed yet", first.pop.every((f) => f.drawn && f.ghost && !f.moved), first.pop);
      check("no blank frame, and the list under a push to its end", blank.length === 0, blank.slice(0, 4));
    }

    // Pictured: the push and the pop at shares of their time.
    const last = threads.at(theme === "dark" ? -1 : -2);
    const picture = async (what, act, shares) => {
      for (const [i, share] of shares.entries()) {
        await run(i ? `(__heldNow.forEach((a) => (a.currentTime = a.effect.getTiming().duration * ${share})), true)` : `(window.__share = ${share}, true)`);
        if (!i) {
          await act();
          await until(`__heldNow.length > 0`, 5000);
        }
        await sleep(200);
        await page.screenshot({ path: join(OUT, `${ENGINE}-${theme}-${what}-${String(Math.round(share * 100)).padStart(2, "0")}.png`) });
      }
      await run(`(window.__share = null, __heldNow.splice(0).forEach((a) => a.play()), true)`);
    };
    await picture("push", () => press(ROW(last)), [0, 0.1, 0.2, 0.4]);
    await until(OPEN(last));
    await sleep(400);
    await picture("pop", () => press(BACK), [0, 0.1, 0.2, 0.4]);
    await until(LIST);
    await ctx.close();
  }
} catch (e) {
  failed++;
  say(`FAIL ${String(e?.stack ?? e)}`);
} finally {
  writeFileSync(join(OUT, `${ENGINE}-notes.txt`), `${lines.join("\n")}\n`);
  await browser.close().catch(() => {});
  demo.removeAllListeners("exit");
  demo.kill();
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
