// Cards beside React and Reply in WebKit (Safari, the PWA on iOS and iPadOS, the apps' own view), which the headless
// Chrome of cards-v2-shots.mjs is not (`architecture/pill-link-cards/design-v2` §8): windows of 700x900, 604x900 and
// 390x844 with a mouse, dark and light, in today's design and the second. The chat never goes sideways; Reply is whole
// beside every card on hover and in focus, and focus on it never moves the chat; a figure is drawn and a plot is walked;
// bars side by side end on one line, whatever drops under a figure.
//
//   node test/cards-v2-engines.mjs <out folder>     (ENGINES=webkit by default)
//
// The engine comes from playwright-core: `npx playwright-core install --with-deps webkit` first. Writes notes.json and a
// picture of each. Exits 1 when a check failed, 2 when nothing could be measured.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoEnv, ephemeralTmpdir, parseAppPort } from "./browser.mjs";
import { REPLIES } from "./cards-reply.mjs";
import { V2, cardsV2, id, statesV2 } from "./cards-v2-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "cards-v2-engines");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const ENGINES = (process.env.ENGINES ?? "webkit").split(",").filter(Boolean);
const WINDOWS = [[700, 900], [604, 900], [390, 844]];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const runs = [];

const pw = await import("playwright-core");
const tmp = ephemeralTmpdir();
const dir = mkdtempSync(join(tmp, "pill-c2e-"));
const demo = spawn(process.execPath, [resolve(HERE, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0"], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
let log = "";
demo.stderr.on("data", (d) => (log += d));

async function check(browser, engine, port, [width, height], mode, design) {
  const tag = `${engine}-${width}x${height}-${mode === "ink" ? "dark" : "light"}-${design}`;
  const found = [];
  const run = { tag, version: browser.version(), found };
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: false, isMobile: false, colorScheme: mode === "ink" ? "dark" : "light" });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 300)));
  const js = (expr) => page.evaluate(expr);
  const until = (expr, ms = 20_000) => page.waitForFunction(expr, null, { timeout: ms, polling: 100 });
  const LEFT = "document.querySelector('.iac-log').scrollLeft";
  try {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}#/`);
    await until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 45_000);
    const cards = [...cardsV2(), ...(design === "v2" ? statesV2().cards.filter((c) => c.card.id === id(64)) : [])];
    const at = Date.now();
    const messages = cards.map((c, i) => ({ message_id: `m${i}`, side: "in", text: "", at: at - (cards.length - i) * 60_000, card: { id: c.card.id, title: c.card.title, view: c.card } }));
    await js(`__pill.inApp.cards(${J({ cards, features: design === "v2" ? V2 : [] })})`);
    await js(`__pill.inApp.standIn(${J({ feed: { rev: 9, thread: "thr_stand_in", typing: false, reactions: {}, messages } })})`);
    await js(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
    await until(`document.querySelectorAll('.iac .iac-card[data-card]').length === ${cards.length} && !document.querySelector('.iac-card.wait') && document.querySelectorAll('.iac-card.v2').length === ${design === "v2" ? cards.length : 0}`);
    await wait(600);
    found.push(...(await js(`${REPLIES}(${cards.length})`)));
    // And by the mouse itself, over one card.
    await js(`(document.querySelector('[data-card="${id(4)}"]').scrollIntoView({ block: 'start' }), true)`);
    await wait(300);
    const box = await js(`(() => { const r = document.querySelector('[data-card="${id(4)}"]').getBoundingClientRect(); return { x: r.x + 30, y: r.y + 24 }; })()`);
    await page.mouse.move(box.x, box.y);
    await wait(350);
    run.hover = await js(`(() => { const a = document.querySelector('[data-card="${id(4)}"]').closest('.iac-bw').querySelector('.iac-acts'); const l = document.querySelector('.iac-log'); return { seen: getComputedStyle(a).visibility, over: Math.round(a.getBoundingClientRect().right - l.getBoundingClientRect().left - l.clientWidth), left: l.scrollLeft }; })()`);
    if (run.hover.seen !== "visible" || run.hover.over > 0 || run.hover.left) found.push(`on hover ${J(run.hover)}`);
    await page.screenshot({ path: join(out, `${tag}-reply.png`) });
    // The wheel sideways over a card moves nothing.
    await page.mouse.wheel(200, 0);
    await wait(250);
    if (await js(LEFT)) found.push(`a wheel sideways moved the chat by ${await js(LEFT)}`);
    if (design === "v2") {
      const P = `document.querySelector('[data-card="${id(1)}"] .c2-plot-b')`;
      await js(`(${P}.scrollIntoView({ block: 'center' }), ${P}.focus(), true)`);
      await page.keyboard.press("Home");
      await wait(200);
      run.plot = await js(`({ at: ${P}.getAttribute('aria-valuenow'), on: ${P}.parentElement.classList.contains('is-on'), figure: Math.round(document.querySelector('[data-card="${id(1)}"] number-flow').getBoundingClientRect().width), line: (document.querySelector('[data-card="${id(1)}"] .c2-ln').getAttribute('d') ?? '').length })`);
      if (run.plot.at !== "0" || !run.plot.on || run.plot.figure < 40 || run.plot.line < 50) found.push(`the plot ${J(run.plot)}`);
      await page.screenshot({ path: join(out, `${tag}-plot.png`) });
      run.bars = await js(`(() => { const [a, b] = [...document.querySelectorAll('[data-card="${id(64)}"] .c2-m')].map((e) => ({ y: e.getBoundingClientRect().top, end: e.querySelector('.c2-mini').getBoundingClientRect().bottom })); return { side: a.y === b.y, step: b.end - a.end }; })()`);
      if (width === 604 ? run.bars.side : !run.bars.side || run.bars.step !== 0) found.push(`the bars ${J(run.bars)}`);
      const past = await js(`(() => { const out = []; for (const c of document.querySelectorAll('.iac-card.v2')) { const b = c.getBoundingClientRect(); for (const e of c.querySelectorAll('.c2-bs *')) { if (e.closest('svg, number-flow') || e.classList.contains('u-sr') || !e.getClientRects().length) continue; const r = e.getBoundingClientRect(); if (r.right > b.right + 1 || r.left < b.left - 1) { out.push(c.dataset.card.slice(-2) + ' ' + (e.className || e.tagName) + ' past the edge'); break; } } } return out; })()`);
      found.push(...past);
    }
  } catch (e) {
    found.push(`threw: ${String(e?.message ?? e).slice(0, 600)}`);
    await page.screenshot({ path: join(out, `${tag}-threw.png`) }).catch(() => {});
  } finally {
    if (errors.length) found.push(`the page threw ${J(errors.slice(-3))}`);
    await ctx.close().catch(() => {});
  }
  return run;
}

let code = 2;
try {
  const port = await new Promise((res, rej) => {
    let said = "";
    demo.stdout.on("data", (d) => {
      said += d;
      const p = parseAppPort(said);
      if (p) res(p);
    });
    demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${log.slice(-2000)}`)));
    setTimeout(() => rej(new Error(`the demo said no port in 90s: ${log.slice(-2000)}`)), 90_000).unref();
  });
  for (const engine of ENGINES) {
    const browser = await pw[engine].launch();
    try {
      for (const size of WINDOWS)
        for (const mode of ["ink", "paper"])
          for (const design of ["today", "v2"]) {
            const run = await check(browser, engine, port, size, mode, design);
            runs.push(run);
            for (const f of run.found) notes.push(`${run.tag}: ${f}`);
            console.log(`${run.tag}: ${run.found.length ? run.found.join("; ") : "ok"} ${J({ hover: run.hover, plot: run.plot, bars: run.bars })}`);
          }
    } finally {
      await browser.close().catch(() => {});
    }
  }
  code = notes.length ? 1 : 0;
} catch (e) {
  notes.push(String(e?.message ?? e));
  console.error(e);
} finally {
  demo.kill("SIGTERM");
  await wait(800);
  rmSync(dir, { recursive: true, force: true });
  writeFileSync(join(out, "notes.json"), J({ notes, runs }, null, 2));
}
console.log(J({ notes }, null, 1));
process.exit(code);
