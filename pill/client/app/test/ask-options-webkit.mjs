// An ask's options, measured in WebKit (itm_01MAADSR3VMQVW4WFWB29MN8QV, Review 1 P2-3): the overlap the owner saw on an
// iPad is WebKit's (a grid fieldset's rows kept a one-line height when the thread narrowed), which the headless Chrome
// of ask-options-split.test.mjs does not draw. The same probes (ask-options-probes.mjs) run here in Playwright's WebKit,
// at the owner's iPad in landscape (1366x1024, the thread narrowed too) and the phone (390x844), in Dark and in Light.
//
//   node test/ask-options-webkit.mjs --label head [--dist <built app>] [--out <dir>]
//
// `PLAYWRIGHT` names the Playwright module to load (default `playwright`). `--dist` serves another build of the app
// (demo/run.mjs `--dist`), so a build of the base is measured the same way. Writes `<out>/webkit-<label>.json` and a
// picture of each cell (`webkit-<label>-<cell>-<theme>-{card,narrowed}.png`). Exits 1 when a fault was measured, so a
// base build that overlaps says so by its exit; 2 when it could not measure at all.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoEnv, ephemeralTmpdir, parseAppPort } from "./browser.mjs";
import { CHOICES, CONTEXT, NARROWED, OPTIONS, askParts, card, cmd, rows, settle } from "./ask-options-probes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, def = "") => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const label = arg("label", "head");
const dist = arg("dist");
const out = resolve(arg("out", "shots-ask-options-webkit"));
mkdirSync(out, { recursive: true });
const J = JSON.stringify;

const CELLS = [
  { name: "ipad-landscape", width: 1366, height: 1024, touch: true, split: true },
  { name: "phone", width: 390, height: 844, touch: true, split: false },
];

const { webkit } = await import(process.env.PLAYWRIGHT || "playwright");
const tmp = ephemeralTmpdir();
const dir = mkdtempSync(join(tmp, "pill-wk-"));
const demo = spawn(process.execPath, [resolve(HERE, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0", ...(dist ? ["--dist", resolve(dist)] : [])], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
let log = "";
demo.stderr.on("data", (d) => (log += d));
const report = { label, dist: dist || "dist", engine: "", cells: [] };
let browser;
let code = 0;
try {
  const port = await new Promise((res, rej) => {
    let said = "";
    demo.stdout.on("data", (d) => {
      said += d;
      const p = parseAppPort(said);
      if (p) res(p);
    });
    demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
    setTimeout(() => rej(new Error(`the demo said no port in 60s: ${log.slice(-2000)}`)), 60_000);
  });
  const hub = join(dir, "hub");
  browser = await webkit.launch();
  report.engine = `webkit ${browser.version()}`;
  console.log(`${label}: ${report.engine}, app on ${port}${dist ? ` (dist ${dist})` : ""}`);
  for (const cell of CELLS) {
    const title = `Venue webkit ${cell.name}`;
    const made = cmd(hub, "thread.create", { title, harness: "claude-code" });
    if (made.ok === false) throw new Error(`thread.create: ${J(made).slice(0, 300)}`);
    const thread = rows(hub, "thread").find((t) => t.title === title && !t.project)?.id;
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${label} ${cell.name} ${theme}`;
      const ask = `Where we hold the launch (webkit ${cell.name} ${mode})`;
      const raised = cmd(hub, "ask.raise", { thread, title: ask, context: CONTEXT, parts: askParts() }, thread);
      if (raised.ok === false) throw new Error(`ask.raise: ${J(raised).slice(0, 300)}`);
      const ctx = await browser.newContext({ viewport: { width: cell.width, height: cell.height }, deviceScaleFactor: 2, hasTouch: cell.touch, isMobile: cell.width <= 600 });
      await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
      const page = await ctx.newPage();
      const run = (expr) => page.evaluate(expr);
      const until = (expr, ms = 20_000) => page.waitForFunction(expr, null, { timeout: ms, polling: 100 });
      await page.goto(`http://127.0.0.1:${port}/?mode=${mode}`);
      await until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      await run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
      await until(`!!${card(ask)}?.querySelector('fieldset.aop .aop-o')`, 30_000);
      await run(`document.fonts.ready.then(() => ${settle})`);
      await run(`${card(ask)}.querySelector('fieldset.aop').scrollIntoView({ block: 'center' })`);
      await run(settle);
      const coarse = await run(`matchMedia('(pointer: coarse)').matches`);
      const rest = await run(OPTIONS(card(ask)));
      await page.screenshot({ path: join(out, `webkit-${label}-${cell.name}-${theme}-card.png`) });
      let split = null;
      if (cell.split) {
        await run(NARROWED(true));
        await run(`${card(ask)}.querySelector('fieldset.aop').scrollIntoView({ block: 'center' })`);
        await run(settle);
        await run(settle);
        split = await run(OPTIONS(card(ask)));
        await page.screenshot({ path: join(out, `webkit-${label}-${cell.name}-${theme}-narrowed.png`) });
      }
      const faults = [
        ...(rest.rows === CHOICES.length ? [] : [`at rest: ${rest.rows} option rows drawn, not ${CHOICES.length}`]),
        ...(rest.sets > 0 && rest.questions === rest.sets ? [] : [`at rest: the question above was found for ${rest.questions}/${rest.sets} groups`]),
        ...rest.faults.map((f) => `at rest: ${f}`),
        ...(split ? (split.rows === CHOICES.length ? [] : [`narrowed: ${split.rows} option rows drawn`]) : []),
        ...(split ? split.faults.map((f) => `narrowed: ${f}`) : []),
      ];
      const row = { cell: cell.name, theme, coarse, widths: { rest: rest.widths, split: split?.widths ?? null }, faults };
      report.cells.push(row);
      console.log(`${tag}: fieldset ${J(rest.widths)}px${split ? ` -> ${J(split.widths)}px narrowed` : ""}; pointer coarse ${coarse}; ${faults.length ? `FAULTS ${J(faults)}` : "no faults"}`);
      if (faults.length) code = 1;
      await ctx.close();
    }
  }
} catch (e) {
  console.error(`${label}: could not measure: ${e.stack || e}`);
  report.error = String(e.message || e);
  code = 2;
} finally {
  writeFileSync(join(out, `webkit-${label}.json`), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {});
  demo.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
