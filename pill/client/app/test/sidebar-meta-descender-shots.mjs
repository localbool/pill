// "Showing all N" / "Showing N" / "N left" (`.sb-meta`, Sidebar.tsx's MoreRow) keep their descenders (waves/active #42822,
// itm_01MABZ3Z17AET4TQ4Y7HMY3D9J): the owner saw the g of "Showing" cut on an iPad held landscape, in Ink. The token is
// one line cut with an ellipsis (`overflow:hidden`), so a line shorter than its type's ascent and descent cuts the g's
// tail off; it is 16px now (the app's small type), where it was `12px/1`.
//
// The real app (demo/run.mjs: a real hub and a stand-in node) in Playwright's Chromium and WebKit (the iPad and iPhone
// apps' engine): Desktop 1440x900 (a mouse), an iPad held upright (834x1194) and landscape (1366x1024), a finger, and a
// phone (390x844), a finger, each in Ink (dark) and Paper (light), left to right and right to left; a project's
// Discussions past their first six, every list of the column drawn in full (Show less beside "Showing all N").
// For every token drawn it reads where its words' baseline is laid out (a zero-size inline-block put before them for the
// reading alone), where its ink runs from that baseline (canvas `measureText` of its words in its font) and where its
// box clips it: the line at least 1.25 its size, `scrollHeight <=
// clientHeight`, and the lowest ink (the g's tail) inside the clip, still cut with an ellipsis on its end. In a narrow
// column (196 to 260px) it reads the same while the token gives way. To prove the reading sees the bug it reads the
// token again under the rule it had (`12px/1`, put back for the reading alone): the g must read as cut there.
// Pictures: WebKit's iPad landscape close-ups of the row before and after, the column and the whole window per view,
// theme and direction, and a contact sheet per engine and theme. Readings to notes.json; exits 1 when one is wrong.
//
//   PLAYWRIGHT_DIR=… node test/sidebar-meta-descender-shots.mjs <folder>
// (PLAYWRIGHT_DIR: a folder where `npm i playwright && npx playwright install --with-deps webkit chromium` ran.)

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAppPort } from "./browser.mjs";

const J = JSON.stringify;
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? "sidebar-meta-descender-shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "ipad-portrait", width: 834, height: 1194, finger: true },
  { view: "ipad-landscape", width: 1366, height: 1024, finger: true },
  { view: "phone", width: 390, height: 844, finger: true, phone: true },
];
const COL = ".app.r27 > .col";
const D_LESS = `${COL} > section:not(.tfl) .row[data-more-toggle=collapse]`;
const EXPAND = `${COL} [data-more-toggle=expand]`;
// The rule the token had before, put back for the "before" reading and picture alone.
const OLD = `.bd .app .col li>.row.sb-more>.sb-meta{font:500 12px/1 var(--pd-sans)!important}`;
// Ink past its clip by any amount is cut: one line for the reading after and the self-check under the old rule alike.
const CLIP_THRESHOLD = 0;

/** Waits up to `ms` for a child to exit; whether it did. Leaves no timer behind (browser.mjs's own). */
function exited(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((res) => {
    const done = (v) => {
      clearTimeout(t);
      child.off("exit", onExit);
      res(v);
    };
    const onExit = () => done(true);
    const t = setTimeout(() => done(false), ms);
    child.once("exit", onExit);
  });
}

async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  const require = createRequire(dir ? join(resolve(dir), "package.json") : import.meta.url);
  const mod = dir ? require("playwright") : await import("playwright");
  let version = null;
  try {
    version = require("playwright/package.json").version;
  } catch {}
  return { chromium: mod.chromium, webkit: mod.webkit, version };
}

/** Every `.sb-meta` drawn in the column: its line, its clip, its laid-out baseline and its ink from there. */
const READ = `(() => {
  const r2 = (n) => Math.round(n * 100) / 100;
  const cv = document.createElement('canvas').getContext('2d');
  const seen = (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0;
  return [...document.querySelectorAll(${J(`${COL} .row.sb-more > .sb-meta`)})].filter(seen).map((m) => {
    const cs = getComputedStyle(m), b = m.getBoundingClientRect();
    const words = m.textContent.trim(), fs = parseFloat(cs.fontSize), lh = parseFloat(cs.lineHeight);
    cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const t = cv.measureText(words);
    const scrollH = m.scrollHeight, clientH = m.clientHeight, cutX = m.scrollWidth > m.clientWidth;
    // The baseline as the engine laid it out: a zero-size inline-block on the baseline (its bottom edge is it, as its
    // overflow is hidden), first in the token so an ellipsis on the end never moves it, gone again before any picture.
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.style.cssText = 'display:inline-block;width:0;height:0;overflow:hidden;vertical-align:baseline;pointer-events:none';
    let baseline;
    m.prepend(mark);
    try {
      baseline = mark.getBoundingClientRect().bottom;
    } finally {
      mark.remove();
    }
    const clipTop = b.top + parseFloat(cs.borderTopWidth), clipBottom = b.bottom - parseFloat(cs.borderBottomWidth);
    const inkTop = baseline - t.actualBoundingBoxAscent, inkBottom = baseline + t.actualBoundingBoxDescent;
    const row = m.closest('.row');
    return {
      words, row: row.querySelector('.one')?.textContent.trim() ?? null, toggle: row.dataset.moreToggle ?? null,
      font: cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight, fs, lh, h: r2(b.height),
      scrollH, clientH, overflow: cs.overflow, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace,
      cutX, w: r2(b.width), baseline: r2(baseline - clipTop),
      ascent: r2(t.fontBoundingBoxAscent), descent: r2(t.fontBoundingBoxDescent), inkDescent: r2(t.actualBoundingBoxDescent),
      below: r2(clipBottom - inkBottom), above: r2(inkTop - clipTop), dir: cs.direction,
    };
  });
})()`;

/** What is wrong with a token as drawn now: its line too short, its words spilling, its ink cut, its ellipsis gone. */
function faults(m) {
  const f = [];
  if (!(m.lh >= 16) || !(m.lh >= 1.25 * m.fs)) f.push(`line ${m.lh}px for ${m.fs}px type`);
  if (m.scrollH > m.clientH) f.push(`scrollHeight ${m.scrollH} > clientHeight ${m.clientH}`);
  if (m.below < CLIP_THRESHOLD) f.push(`descender cut by ${-m.below}px`);
  if (m.above < CLIP_THRESHOLD) f.push(`ascender cut by ${-m.above}px`);
  if (m.textOverflow !== "ellipsis" || m.whiteSpace !== "nowrap") f.push(`no ellipsis (${m.textOverflow}, ${m.whiteSpace})`);
  return f;
}

const notes = { engines: {}, playwright: null, runs: [], narrow: [], before: [], teardown: null, wrong: [] };
const pics = { surface: {}, closeups: [] };
let demo, dir;
const browsers = [];
try {
  const pw = await playwright();
  notes.playwright = pw.version;
  dir = mkdtempSync(join(tmpdir(), "pill-sbmeta-"));
  demo = spawn(process.execPath, [resolve(here, "../demo/run.mjs"), "--port", "0", "--dir", dir, "--quiet"], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  demo.stderr.on("data", (d) => (said += d));
  const port = await new Promise((res, rej) => {
    let text = "";
    demo.stdout.on("data", (d) => {
      text += d;
      const p = parseAppPort(text);
      if (p) res(p);
    });
    demo.on("error", rej);
    demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${said.slice(-2000)}`)));
  });
  const project = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8")).projects[0];
  let seeded = false;
  for (const [engine, type] of [["webkit", pw.webkit], ["chromium", pw.chromium]]) {
    const browser = await type.launch();
    browsers.push(browser);
    notes.engines[engine] = browser.version();
    for (const v of VIEWS) {
      for (const mode of ["ink", "paper"]) {
        const theme = mode === "ink" ? "dark" : "light";
        for (const d of ["ltr", "rtl"]) {
          const tag = `${engine}-${v.view}-${v.width}x${v.height}${v.finger ? "-coarse" : "-fine"}-${theme}-${d}`;
          const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 2, hasTouch: v.finger, isMobile: !!v.phone });
          await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
          const page = await ctx.newPage();
          try {
            if (engine === "chromium") {
              const cdp = await ctx.newCDPSession(page);
              const media = (hover, pointer) => ["hover", "any-hover"].map((name) => ({ name, value: hover })).concat(["pointer", "any-pointer"].map((name) => ({ name, value: pointer })));
              await cdp.send("Emulation.setEmulatedMedia", { features: v.finger ? media("none", "coarse") : media("hover", "fine") });
            }
            await page.goto(`http://127.0.0.1:${port}/?mode=${mode}#/`);
            await page.waitForFunction((m) => typeof __pill !== "undefined" && __pill.the().status.caughtUp && document.documentElement.dataset.mode === m, mode, { timeout: 60_000 });
            // Discussions past their first six, once (the hub keeps them).
            if (!seeded) {
              for (let i = 1; i <= 12; i++) await page.evaluate(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Design review ${i}", harness: "claude-code" }).answer`);
              seeded = true;
            }
            if (d === "rtl") await page.evaluate(`(document.documentElement.dir = 'rtl', true)`);
            await page.evaluate(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
            if (v.phone) {
              const BACK = `document.querySelector('.main .pgh button[aria-label="Back"], .main .u-bar button[aria-label="Back"]')`;
              await page.waitForFunction(`!!document.querySelector('.app.side .col li.trw') || !!${BACK}`, null, { timeout: 20_000 });
              await page.evaluate(`(document.querySelector('.app.side') || ${BACK}?.click(), true)`);
            }
            await page.waitForFunction(`document.querySelectorAll(${J(`${COL} section:not(.tfl) li.trw`)}).length >= 3`, null, { timeout: 30_000 });
            const pointer = await page.evaluate(`matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'`);
            // Every list of the column drawn in full: Show less beside "Showing all N" (or "Showing N" past a hub's page).
            for (let i = 0; i < 16 && (await page.evaluate(`!!document.querySelector(${J(EXPAND)})`)); i++) {
              await page.evaluate(`(document.querySelector(${J(EXPAND)}).click(), true)`);
              await wait(150);
            }
            await page.waitForSelector(D_LESS, { timeout: 10_000 });
            await page.evaluate(`document.fonts.ready.then(() => true)`);
            await wait(300);
            const metas = await page.evaluate(READ);
            notes.runs.push({ tag, pointer, metas });
            if (!metas.some((m) => /^Showing/.test(m.words))) notes.wrong.push(`${tag}: no "Showing …" token drawn: ${J(metas.map((m) => m.words))}`);
            for (const m of metas) for (const x of faults(m)) notes.wrong.push(`${tag}: "${m.words}" ${x}`);
            console.log(`${metas.some((m) => faults(m).length) ? "FAIL" : "ok"} ${tag} (${pointer}): ${metas.map((m) => `${m.words} [${m.font}, ink ${m.below}px clear]`).join("; ")}`);

            // The row in view a third down the column, then the column and the whole window.
            await page.evaluate(`(() => { const c = document.querySelector(${J(COL)}), el = document.querySelector(${J(D_LESS)}); c.scrollTop += el.getBoundingClientRect().top - c.getBoundingClientRect().top - c.clientHeight / 3; return true; })()`);
            await wait(250);
            const col = await page.evaluate(`(() => { const b = document.querySelector(${J(COL)}).getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; })()`);
            const full = join(out, `${tag}-window.png`), colf = join(out, `${tag}-column.png`);
            await page.screenshot({ path: full });
            await page.screenshot({ path: colf, clip: { x: Math.max(0, col.x), y: Math.max(0, col.y), width: Math.min(col.width, v.width), height: Math.min(col.height, v.height) } });
            (pics.surface[`${engine}-${theme}`] ??= []).push({ label: `${v.view} ${v.width}×${v.height} ${v.finger ? "coarse" : "fine"} · ${d.toUpperCase()}`, file: colf, full });

            // Before and after, in WebKit on the iPad held landscape (the owner's report) and the phone: the row close up.
            const closeup = engine === "webkit" && (v.view === "ipad-landscape" || v.view === "phone");
            const rowClip = `(() => { const b = document.querySelector(${J(D_LESS)}).getBoundingClientRect(); return { x: Math.max(0, b.left - 6), y: Math.max(0, b.top - 6), width: b.width + 12, height: b.height + 12 }; })()`;
            if (closeup) {
              const after = join(out, `${tag}-closeup-after.png`);
              await page.screenshot({ path: after, clip: await page.evaluate(rowClip) });
              await page.addStyleTag({ content: OLD });
              await wait(200);
              const old = await page.evaluate(READ);
              const before = join(out, `${tag}-closeup-before.png`);
              await page.screenshot({ path: before, clip: await page.evaluate(rowClip) });
              await page.evaluate(`(document.querySelectorAll('style').forEach((s) => s.textContent.includes('12px/1 var(--pd-sans)!important') && s.remove()), true)`);
              pics.closeups.push({ label: `WebKit · ${v.view} ${v.width}×${v.height} · ${theme} · ${d.toUpperCase()}`, before, after });
              notes.before.push({ tag, metas: old });
              const g = old.find((m) => /^Showing/.test(m.words));
              // The reading must see the bug it is for: under `12px/1` the g of "Showing" reads as cut.
              if (!g || !(g.below < CLIP_THRESHOLD)) notes.wrong.push(`${tag}: under the old 12px/1 the g read as whole (${J(g)}): the reading proves nothing`);
            }
            // In a narrow column the token gives way with an ellipsis and still keeps its g whole (not on a phone, whose
            // column is the screen's).
            if (!v.phone && engine === "webkit" && mode === "ink") {
              for (let w = 196; w <= 260; w += 4) {
                await page.evaluate(`(document.querySelector('.app.r27').style.setProperty('--col-w', '${w}px'), true)`);
                await wait(120);
                const r = (await page.evaluate(READ)).filter((m) => /^Showing/.test(m.words));
                notes.narrow.push({ tag, w, metas: r.map((m) => ({ words: m.words, w: m.w, cutX: m.cutX, below: m.below })) });
                for (const m of r) for (const x of faults(m)) notes.wrong.push(`${tag} at ${w}px: "${m.words}" ${x}`);
              }
              await page.evaluate(`(document.querySelector('.app.r27').style.removeProperty('--col-w'), true)`);
            }
          } catch (e) {
            notes.wrong.push(`${tag}: ${String(e?.stack ?? e).slice(0, 600)}`);
            console.log(`missed ${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
          } finally {
            await ctx.close();
          }
        }
      }
    }
  }

  // Contact sheets: the close-ups before and after (blown up, pixel for pixel), and the column per engine and theme.
  const sheet = async (name, title, body) => {
    const ctx = await browsers[browsers.length - 1].newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.setContent(`<!doctype html><body style="margin:0;padding:20px;background:#8a8a8a;font:600 15px system-ui;color:#111"><h1 style="margin:0 0 14px;font-size:20px">${title}</h1>${body}</body>`);
    await page.evaluate(`Promise.all([...document.images].map((i) => i.decode())).then(() => true)`);
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    await ctx.close();
  };
  const img = (file, style) => `<img style="display:block;${style}" src="data:image/png;base64,${readFileSync(file).toString("base64")}">`;
  if (pics.closeups.length) {
    await sheet(
      "sheet-webkit-before-after",
      `"Showing all N" in WebKit, close up (×3): before (12px/1, the g cut) · after (12px/16px)`,
      pics.closeups
        .map((c) => `<figure style="margin:0 0 18px"><figcaption style="margin:0 0 6px">${c.label}</figcaption><div style="display:flex;gap:24px;align-items:flex-start"><div><div style="margin:0 0 4px">Before</div>${img(c.before, "zoom:1.5;image-rendering:pixelated")}</div><div><div style="margin:0 0 4px">After</div>${img(c.after, "zoom:1.5;image-rendering:pixelated")}</div></div></figure>`)
        .join(""),
    );
  }
  for (const [k, list] of Object.entries(pics.surface)) {
    await sheet(
      `sheet-${k}`,
      `Sidebar, every list drawn in full (Show less · Showing all N) — ${k}`,
      `<div style="display:grid;grid-template-columns:repeat(4,370px);gap:16px;align-items:start">${list.map((p) => `<figure style="margin:0"><figcaption style="margin:0 0 6px">${p.label}</figcaption>${img(p.file, "width:100%")}</figure>`).join("")}</div>`,
    );
  }
} catch (e) {
  notes.wrong.push(`threw: ${String(e?.stack ?? e).slice(0, 2000)}`);
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  // As browser.mjs's openApp() stops its demo: asked to stop (SIGTERM, so it stops its hub, which may still be writing
  // its data) and killed if it has not in 5 s; our ends of its pipes closed last, so nothing keeps this process alive.
  const down = { killed: false, exited: true, removed: !dir };
  if (demo && demo.exitCode === null && demo.signalCode === null) {
    demo.kill("SIGTERM");
    if (!(await exited(demo, 5_000))) {
      down.killed = demo.kill("SIGKILL");
      down.exited = await exited(demo, 1_000);
    }
  }
  if (demo) {
    await wait(300);
    for (const s of [demo.stdout, demo.stderr]) s?.destroy();
    Object.assign(down, { code: demo.exitCode, signal: demo.signalCode });
  }
  if (dir) {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).then(
      () => (down.removed = true),
      (e) => notes.wrong.push(`the demo's folder ${dir} left behind: ${e?.code ?? e}`),
    );
  }
  if (!down.exited) notes.wrong.push(`the demo still running after SIGKILL`);
  notes.teardown = down;
  writeFileSync(join(out, "notes.json"), J(notes, null, 2) + "\n");
}
console.log(`teardown: ${J(notes.teardown)}`);
for (const e of Object.keys(notes.engines)) {
  const ms = notes.runs.filter((r) => r.tag.startsWith(`${e}-`)).flatMap((r) => r.metas);
  const lo = (k) => (ms.length ? Math.min(...ms.map((m) => m[k])) : null);
  console.log(`${e}: ${ms.length} tokens, least ink clear below ${lo("below")}px, above ${lo("above")}px`);
}
const g = notes.before.map((b) => b.metas.find((m) => /^Showing/.test(m.words))?.below ?? null);
console.log(`before (12px/1, WebKit): ${g.filter((x) => x !== null && x < CLIP_THRESHOLD).length}/${g.length} read as cut, below ${J(g)}`);
console.log(`narrow: least ink clear below ${notes.narrow.length ? Math.min(...notes.narrow.flatMap((n) => n.metas.map((m) => m.below))) : null}px`);
console.log(`runs: ${notes.runs.length}, before readings: ${notes.before.length}, narrow readings: ${notes.narrow.length}, narrow cut with an ellipsis: ${notes.narrow.filter((n) => n.metas.some((m) => m.cutX)).length}`);
console.log(`wrong (${notes.wrong.length}):\n${notes.wrong.join("\n")}`);
process.exit(notes.runs.length === 32 && !notes.wrong.length ? 0 : 1);
