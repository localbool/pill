// The In-app chat's keyboard residuals (#41843 R-1..R-3) in the engines the headless Chrome of in-app-shots.mjs is
// not: Firefox (where React keeps the focus after a click, the case R-1 is about) and WebKit (Safari, the PWA on iOS
// and iPadOS, the apps' WKWebView). A desktop with a mouse (1440x900), in Ink and Paper, on the stand-in conversation.
//
//   R-1  React pressed by the mouse (and then holding the focus, as Firefox and a screen reader leave it): Escape,
//        with the mouse moved off the message, puts the bar away and gives the message the focus back as the
//        keyboard's (:focus-visible), so React and Reply show by the focus alone.
//   R-2  A message cut by the log's top edge: Enter opens the bar over it and the tapback the focus lands on is in view.
//   R-3  A message of whitespace alone, with nothing attached, draws nothing: no empty group to stop on.
//   base Enter on a message puts the focus in the bar; Escape gives it back to the message.
//
//   node test/in-app-engines.mjs <out folder>          (ENGINES=firefox,webkit by default; chromium too if named)
//
// The engines come from playwright-core (the app's devDependency): `npx playwright-core install --with-deps firefox
// webkit` first. Every wait is named, and one that runs out says what the page held (its address, whether the app's
// test hooks are up, its mode, the errors it threw) instead of a bare timeout; each engine has a cap of its own, so one
// that hangs is reported and the next still runs. Writes <out>/notes.json ({ notes, runs }) and a picture per check.
// Exits 1 when a check failed, 2 when nothing could be measured.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoEnv, ephemeralTmpdir, parseAppPort } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "in-app-engines");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const ENGINES = (process.env.ENGINES ?? "firefox,webkit").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const ENGINE_CAP_MS = Number(process.env.ENGINE_CAP_MS ?? 240_000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function feed(long = false) {
  const now = Date.now();
  if (long) {
    const messages = Array.from({ length: 30 }, (_, i) => ({ message_id: `l${i}`, side: i % 2 ? "in" : "out", text: `Line ${i}: the plan for Thursday, the table at Alserkal and who comes along.`, at: now - (30 - i) * 60_000 }));
    return { rev: 8, thread: "thr_stand_in", typing: false, messages, reactions: {} };
  }
  const at = (min) => now - min * 60_000;
  return {
    rev: 7,
    thread: "thr_stand_in",
    typing: false,
    messages: [
      { message_id: "m1", side: "out", text: "Morning! Can you move my 2pm with Tariq to Thursday afternoon?", at: at(9), read_at: at(8.5) },
      { message_id: "m2", side: "in", text: "Done. Moved to Thursday 15:00, and Tariq confirmed.", at: at(8) },
      { message_id: "m4", side: "out", text: "Save this spot in Alserkal for next time Sam visits", at: at(5.9), read_at: at(5.5) },
      { message_id: "m5", side: "in", text: "Saved to your Dubai spots note. Want me to text Sam your afternoon slots too?", at: at(5) },
      { message_id: "mw", side: "in", text: "  \n ", at: at(3) },
      { message_id: "m6", side: "out", text: "Yes, send him 16:00 or 17:00", at: at(1) },
    ],
    reactions: { m2: [{ emoji: "like", by: "member", at: at(7.5) }] },
  };
}

const pw = await import("playwright-core");
const tmp = ephemeralTmpdir();
const dir = mkdtempSync(join(tmp, "pill-iae-"));
const demo = spawn(process.execPath, [resolve(HERE, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--threads", "0"], { env: demoEnv(tmp), stdio: ["ignore", "pipe", "pipe"] });
let log = "";
demo.stderr.on("data", (d) => (log += d));
const notes = [];
const runs = [];
let measured = 0;

/** One engine and mode: every check, with what it read. */
async function check(browser, engine, mode, port) {
  const tag = `${engine}-${mode === "ink" ? "dark" : "light"}`;
  const run = { engine, version: browser.version(), mode, found: [] };
  const found = run.found;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, hasTouch: false });
  await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 300)));
  const js = (expr) => page.evaluate(expr);
  /** What the page holds now, for a wait that ran out. */
  const state = async () =>
    js(`({ href: location.href, pill: typeof __pill, inApp: typeof __pill !== 'undefined' && !!__pill.inApp, mode: document.documentElement.dataset.mode ?? null, test: globalThis.__PILL_TEST__ === true, active: document.activeElement?.className || document.activeElement?.tagName || null, bubbles: document.querySelectorAll('.iac .iac-b').length, text: (document.body?.innerText ?? '').slice(0, 160) })`).catch((e) => ({ unreadable: String(e).slice(0, 200) }));
  const until = async (label, expr, ms = 15_000) => {
    try {
      await page.waitForFunction(expr, null, { timeout: ms, polling: 100 });
      return true;
    } catch (e) {
      throw new Error(`wait "${label}" ran out after ${ms}ms: ${J(await state())}${errors.length ? ` errors ${J(errors.slice(-3))}` : ""}`);
    }
  };
  const shot = (name) => page.screenshot({ path: join(out, `${tag}-${name}.png`) }).catch(() => {});
  const LAST = `[...document.querySelectorAll('.iac-run.in .iac-bw')].at(-1)`;
  try {
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}#/`);
    await until("the app's test hooks and its mode", `typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 45_000);
    run.fine = await js(`matchMedia('(hover: hover) and (pointer: fine)').matches`);
    if (!run.fine) found.push("the page reads no mouse ((hover: hover) and (pointer: fine)): React and the bar are a finger's here");
    await js(`__pill.inApp.standIn(${J({ feed: feed() })})`);
    await js(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
    await until("the chat's bubbles", `document.querySelectorAll('.iac .iac-b').length >= 5`);
    await wait(400);

    // R-3
    run.r3 = await js(`({ blank: !!document.querySelector('[data-mid="mw"]'), empty: [...document.querySelectorAll('.iac-bw')].filter((b) => !b.querySelector('.iac-bub, .iac-photo, .iac-file')).length })`);
    if (run.r3.blank || run.r3.empty) found.push(`R-3: ${J(run.r3)}`);

    // base: Enter on the assistant's last message puts the focus in the bar; Escape gives it back.
    await js(`(() => { const b = ${LAST}; b.scrollIntoView({ block: 'center' }); b.focus(); return true; })()`);
    await page.keyboard.press("Enter");
    await until("Enter: the focus in the bar", `!!document.activeElement?.closest('.iac-bar')`, 5_000);
    await page.keyboard.press("Escape");
    await until("Escape from the bar: the message focused", `!document.querySelector('.iac-bar') && document.activeElement === ${LAST}`, 5_000);
    run.base = true;

    // R-1: the mouse over the message, React clicked, then the focus on React (Firefox keeps it there after a click; a
    // screen reader's click leaves it too); Escape.
    const box = await js(`(() => { const r = ${LAST}.querySelector('.iac-bub').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse.move(box.x, box.y);
    await wait(250);
    const react = await js(`(() => { const r = ${LAST}.querySelector('.iac-act[aria-label="React"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; })()`);
    await page.mouse.click(react.x, react.y);
    await until("React clicked: the bar up", `!!document.querySelector('.iac-bar')`, 5_000);
    run.r1 = { clickFocus: await js(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null`) };
    await js(`${LAST}.querySelector('.iac-act[aria-label="React"]').focus(); true`);
    run.r1.before = await js(`document.activeElement?.getAttribute('aria-label') ?? null`);
    // The mouse off the message first: React and Reply then show only for the keyboard's focus, never the hover.
    await page.mouse.move(2, 2);
    await wait(250);
    await page.keyboard.press("Escape");
    await until("Escape from React: the bar away", `!document.querySelector('.iac-bar')`, 5_000);
    await wait(200);
    Object.assign(run.r1, await js(`({ onMessage: document.activeElement === ${LAST}, focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.className ?? document.activeElement?.tagName ?? null, visible: !!document.activeElement?.matches(':focus-visible'), hovered: ${LAST}.matches(':hover'), acts: getComputedStyle(${LAST}.querySelector('.iac-acts')).visibility })`));
    if (run.r1.before !== "React") found.push(`R-1: React would not take the focus (${J(run.r1.before)})`);
    else if (!run.r1.onMessage) found.push(`R-1: Escape from React left the focus on ${J(run.r1.focus)}`);
    else {
      if (!run.r1.visible) found.push("R-1: the message took the focus back, not as the keyboard's (:focus-visible)");
      if (run.r1.hovered) found.push("R-1: the mouse is still over the message, so React and Reply could show by hover");
      if (run.r1.acts !== "visible") found.push(`R-1: React and Reply hidden from the keyboard's focus (${run.r1.acts})`);
    }
    await shot("r-1");

    // R-2: a message at the log's top edge; Enter; the focused tapback in view.
    await js(`__pill.inApp.standIn(${J({ feed: feed(true) })})`);
    await until("the long conversation", `document.querySelectorAll('.iac .iac-b').length >= 30`);
    await wait(500);
    const TOP = `document.querySelector('[data-mid="l11"] > .iac-bw')`;
    await js(`(() => { const l = document.querySelector('.iac-log'), b = ${TOP}; l.scrollTop += b.getBoundingClientRect().top - l.getBoundingClientRect().top + 12; b.focus({ preventScroll: true }); return true; })()`);
    await wait(300);
    const edge = await js(`Math.round(${TOP}.getBoundingClientRect().top - document.querySelector('.iac-log').getBoundingClientRect().top)`);
    await page.keyboard.press("Enter");
    await until("Enter at the top edge: the focus in the bar", `!!document.activeElement?.closest('.iac-bar')`, 5_000);
    await wait(300);
    run.r2 = await js(`(() => { const l = document.querySelector('.iac-log').getBoundingClientRect(), r = document.activeElement.getBoundingClientRect(); return { edge: ${edge}, top: Math.round(r.top - l.top), bottom: Math.round(l.bottom - r.bottom), shown: r.top >= l.top - 1 && r.bottom <= l.bottom + 1 }; })()`);
    if (edge > -4) found.push(`R-2: the message is not cut by the top edge (${edge}px), so the check proves nothing`);
    if (!run.r2.shown) found.push(`R-2: the focused tapback is off the log: ${J(run.r2)}`);
    await shot("r-2");
    measured++;
  } catch (e) {
    found.push(`threw: ${String(e?.message ?? e).slice(0, 900)}`);
    await shot("threw");
  } finally {
    if (errors.length) run.errors = errors.slice(-5);
    await ctx.close().catch(() => {});
  }
  return run;
}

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
    setTimeout(() => rej(new Error(`the demo said no port in 90s: ${log.slice(-2000)}`)), 90_000);
  });
  for (const engine of ENGINES) {
    let browser;
    try {
      browser = await pw[engine].launch();
      console.log(`${engine} ${browser.version()}, app on ${port}`);
      for (const mode of MODES) {
        const tag = `${engine}-${mode === "ink" ? "dark" : "light"}`;
        let timer;
        const capped = new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`${tag}: over its cap of ${ENGINE_CAP_MS}ms`)), ENGINE_CAP_MS)));
        const run = await Promise.race([check(browser, engine, mode, port), capped]).catch((e) => ({ engine, mode, found: [`hung: ${String(e?.message ?? e)}`] }));
        clearTimeout(timer);
        runs.push(run);
        for (const f of run.found) notes.push(`${tag}: ${f}`);
        console.log(`${tag}: ${run.found.length ? run.found.join("; ") : "ok"} ${J({ r1: run.r1, r2: run.r2, r3: run.r3 })}`);
      }
    } catch (e) {
      notes.push(`${engine}: could not launch: ${String(e?.message ?? e).slice(0, 400)}`);
    } finally {
      await browser?.close().catch(() => {});
    }
  }
  code = notes.length ? 1 : 0;
  if (!measured) code = 2;
} catch (e) {
  notes.push(`could not measure: ${String(e?.message ?? e).slice(0, 1500)}`);
  code = 2;
} finally {
  writeFileSync(join(out, "notes.json"), J({ notes, runs }, null, 2));
  demo.kill("SIGTERM");
  await wait(300);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}
console.log(notes.length ? `${notes.length} note(s):\n - ${notes.join("\n - ")}` : "no notes");
process.exit(code);
